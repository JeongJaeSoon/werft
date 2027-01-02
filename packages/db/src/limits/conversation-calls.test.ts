import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationCallClass,
  type ConversationId,
  type ConversationTopicId,
  conversationCallIdSchema,
  conversationCallKeySchema,
  conversationIdSchema,
  conversationTopicIdSchema,
} from "@werft-ai/contracts";
import {
  type BudgetRoot,
  CONVERSATION_CALL_TOKEN_PREFIX,
  chargeSettledUsage,
  conversationCallGates,
  conversationCallReserve,
  createConversationCalls,
  createWorkerGateway,
  hashConversationCallToken,
  NO_CONVERSATION,
  type ProviderUsage,
  reservationTokens,
  type SessionCatalog,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { and, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationCalls } from "../conversations/conversation-call-store.ts";
import { CONVERSATION_TURN_QUEUE_CHANNEL } from "../conversations/conversation-turn-queue.ts";
import { dropBufferedInputs } from "../conversations/judgment-buffer.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agents,
  budgetAccounts,
  budgetLimits,
  budgetReservations,
  conversationCalls,
  conversationInputs,
  conversations,
  conversationTopics,
  memberTeams,
  providerUsage,
  sessions,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import {
  lockBudgetCall,
  reserveBudgetIn,
  saveBudgetLimit,
} from "./budget-accounts.ts";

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

const WORKSPACE = "00000000-0000-4000-8000-0000000000c2";
const CONNECTION = "conn-messages";
const MODEL = "claude-haiku-4-5";
const LIMITS = { model: MODEL, maxTokens: 256, maxRequestBytes: 4_096 };
const RESERVE = conversationCallReserve(LIMITS);

const catalog = {
  connections: {
    [CONNECTION]: {
      provider: {
        kind: "anthropic",
        endpoint: "https://api.anthropic.invalid",
        auth: { kind: "api_key", value: "k", ref: { stored: "c" } },
      },
      models: [MODEL],
    },
    "conn-local": {
      provider: {
        kind: "anthropic",
        endpoint: "http://litellm:4000",
        billing: "none",
        auth: { kind: "api_key", value: "k", ref: { stored: "c" } },
      },
      models: [MODEL],
    },
  },
} as unknown as Pick<SessionCatalog, "connections">;

const USED: ProviderUsage = {
  model: MODEL,
  inputTokens: 900,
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
};
const BILLED = 0.0021;

const TEAM = "T0CALLS";
// Each agent's one channel conversation, which its calls name by default.
const conversationOf = new Map<string, ConversationId>();

async function agentOf(options: { teamArchived?: boolean } = {}) {
  const teamId = crypto.randomUUID();
  const agentId = crypto.randomUUID();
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
  const conversationId = conversationIdSchema.parse(crypto.randomUUID());
  await db.insert(conversations).values({
    id: conversationId,
    workspaceId: WORKSPACE,
    agentId,
    kind: "channel",
    teamId: TEAM,
    channelId: `C${agentId.slice(0, 8)}`,
  });
  conversationOf.set(agentId, conversationId);
  return { agentId, teamId, conversationId };
}

async function topicOf(agentId: string, conversationId: ConversationId) {
  const id = conversationTopicIdSchema.parse(crypto.randomUUID());
  await db.insert(conversationTopics).values({
    id,
    workspaceId: WORKSPACE,
    agentId,
    conversationId,
    conversationKind: "channel",
    slackTeamId: TEAM,
    slackChannelId: `C${agentId.slice(0, 8)}`,
    slackThreadTs: `${Date.now()}.${Math.floor(Math.random() * 1e6)}`,
  });
  return id;
}

// m2 by default, held by no channel's limit.
const keyOf = (callClass: ConversationCallClass = "m2") =>
  conversationCallKeySchema.parse(`${crypto.randomUUID()}:${callClass}`);

type Judgment = Partial<{
  conversationId: ConversationId;
  topicId: ConversationTopicId | null;
  callClass: ConversationCallClass;
  releaseId: string | null;
  callKey: ReturnType<typeof keyOf>;
  attempt: number;
}>;

const store = () => createPostgresConversationCalls(db);
const calls = () => createConversationCalls({ store: store(), catalog });

function issue(
  agentId: string,
  root: BudgetRoot,
  connectionId = CONNECTION,
  judgment: Judgment = {},
) {
  const callClass = judgment.callClass ?? "m2";
  return calls().issue({
    workspaceId: WORKSPACE,
    agentId,
    conversationId:
      conversationOf.get(agentId) ??
      conversationIdSchema.parse(crypto.randomUUID()),
    topicId: null,
    releaseId: null,
    callKey: keyOf(callClass),
    attempt: 1,
    ...judgment,
    callClass,
    root,
    connectionId,
    ...LIMITS,
  });
}

async function issued(
  agentId: string,
  root: BudgetRoot,
  judgment: Judgment = {},
) {
  const result = await issue(agentId, root, CONNECTION, judgment);
  if (result.outcome !== "issued") {
    throw new Error(`not issued: ${JSON.stringify(result)}`);
  }
  return result;
}

const grant = (token: string, exchangeId: string) =>
  store().authorizeAtomic({
    tokenHash: hashConversationCallToken(token),
    exchangeId,
  });

const settle = (
  callId: Awaited<ReturnType<typeof issued>>["callId"],
  exchangeId: string,
  usage: ProviderUsage = USED,
) =>
  store().settleAtomic({
    callId,
    exchangeId,
    usage,
    priceFor: () => ({ costUsd: BILLED, pricedBy: "table" }),
  });

async function callOf(id: string) {
  const [row] = await db
    .select()
    .from(conversationCalls)
    .where(eq(conversationCalls.id, id as never));
  return row;
}

async function reservationOf(callId: string) {
  const [row] = await db
    .select()
    .from(budgetReservations)
    .where(eq(budgetReservations.callId, callId));
  return row;
}

async function accountOf(ownerId: string) {
  const [account] = await db
    .select()
    .from(budgetAccounts)
    .where(eq(budgetAccounts.ownerId, ownerId));
  return account;
}

const person = (userId: string): BudgetRoot => ({ kind: "user", userId });

describe("a conversation call's reservation", () => {
  test("a person's call: reserved before the token, used once, settled on the agent's account", async () => {
    const { agentId } = await agentOf();
    const userId = crypto.randomUUID();
    const call = await issued(agentId, person(userId));
    expect(call.token.startsWith(CONVERSATION_CALL_TOKEN_PREFIX)).toBe(true);

    expect(await callOf(call.callId)).toMatchObject({
      state: "reserved",
      rootKind: "user",
      requesterUserId: userId,
      model: MODEL,
      maxTokens: LIMITS.maxTokens,
      maxRequestBytes: LIMITS.maxRequestBytes,
      exchangeId: null,
    });
    // Only its hash is kept.
    const stored = await callOf(call.callId);
    expect(Buffer.from(stored?.tokenHash ?? []).toString()).not.toContain(
      call.token,
    );
    expect(await reservationOf(call.callId)).toMatchObject({
      state: "reserved",
      rootKind: "user",
      tokens: RESERVE.tokens,
    });
    expect(await accountOf(agentId)).toMatchObject({
      ownerKind: "agent",
      reservedTokens: RESERVE.tokens,
      spentTokens: 0,
    });
    expect(await accountOf(userId)).toBeUndefined();

    const exchange = crypto.randomUUID();
    expect(await grant(call.token, exchange)).toEqual({
      outcome: "ok",
      callId: call.callId,
      connectionId: CONNECTION,
      path: "/v1/messages",
      model: MODEL,
      maxTokens: LIMITS.maxTokens,
      maxRequestBytes: LIMITS.maxRequestBytes,
    });
    expect((await callOf(call.callId))?.state).toBe("in_flight");
    // The proxy's regrant of the same exchange passes; another is refused.
    expect((await grant(call.token, exchange)).outcome).toBe("ok");
    expect((await grant(call.token, crypto.randomUUID())).outcome).toBe(
      "invalid_token",
    );

    expect(await settle(call.callId, exchange)).toEqual({
      outcome: "settled",
      costUsd: BILLED,
      unmetered: false,
      model: MODEL,
      pricedBy: "table",
    });
    expect(await callOf(call.callId)).toMatchObject({
      state: "settled",
      costUsd: BILLED,
      tokens: reservationTokens(USED),
      usage: USED,
    });
    expect(await reservationOf(call.callId)).toMatchObject({
      state: "settled",
      settledCostUsd: BILLED,
      settledTokens: reservationTokens(USED),
    });
    expect(await accountOf(agentId)).toMatchObject({
      reservedTokens: 0,
      reservedCostUsd: 0,
      spentCostUsd: BILLED,
      spentTokens: reservationTokens(USED),
    });
    // No session's usage, and a token used up.
    expect(await db.select().from(providerUsage)).toEqual([]);
    expect(await db.select().from(sessions)).toEqual([]);
    expect((await grant(call.token, exchange)).outcome).toBe("invalid_token");
  });

  test("a call of no conversation is on the agent's budget, up to where its own work stops, and refused at none", async () => {
    const { agentId } = await agentOf();
    const own = () =>
      calls().issue({
        workspaceId: WORKSPACE,
        agentId,
        ...NO_CONVERSATION,
        root: { kind: "none" },
        connectionId: CONNECTION,
        ...LIMITS,
      });
    const budget = (costUsd: number) =>
      saveBudgetLimit(db, WORKSPACE, { kind: "agent", agentId }, { costUsd });

    await budget(0);
    expect(await own()).toMatchObject({ outcome: "refused", by: "budget" });
    await budget(RESERVE.costUsd * 2);
    const call = await own();
    if (call.outcome !== "issued") throw new Error(call.outcome);
    expect(await callOf(call.callId)).toMatchObject({
      state: "reserved",
      rootKind: "none",
      ...NO_CONVERSATION,
    });
    expect(await own()).toMatchObject({ outcome: "refused", by: "budget" });

    const exchange = crypto.randomUUID();
    await grant(call.token, exchange);
    expect(await settle(call.callId, exchange)).toMatchObject({
      outcome: "settled",
      costUsd: BILLED,
    });
    expect(await accountOf(agentId)).toMatchObject({
      reservedCostUsd: 0,
      spentCostUsd: BILLED,
    });
  });

  test("a call the provider answered 429, settled at no tokens, leaves no reservation: the next call is not refused for budget", async () => {
    const { agentId } = await agentOf();
    // Room for one held reserve and not two.
    await saveBudgetLimit(
      db,
      WORKSPACE,
      { kind: "agent", agentId },
      { costUsd: RESERVE.costUsd * 2 },
    );
    const refused = await issued(agentId, { kind: "none" });
    expect((await issue(agentId, { kind: "none" })).outcome).toBe("refused");

    const exchange = crypto.randomUUID();
    await grant(refused.token, exchange);
    const none = { ...USED, inputTokens: 0, outputTokens: 0 };
    expect(await settle(refused.callId, exchange, none)).toMatchObject({
      outcome: "settled",
    });
    expect(await accountOf(agentId)).toMatchObject({
      reservedTokens: 0,
      reservedCostUsd: 0,
      spentTokens: reservationTokens(none),
    });
    expect((await issue(agentId, { kind: "none" })).outcome).toBe("issued");
  });

  test("a report again: the same usage replays, other usage or another exchange conflicts", async () => {
    const { agentId } = await agentOf();
    const call = await issued(agentId, person(crypto.randomUUID()));
    const exchange = crypto.randomUUID();
    await grant(call.token, exchange);
    expect((await settle(call.callId, exchange)).outcome).toBe("settled");
    expect(await settle(call.callId, exchange)).toEqual({
      outcome: "already_settled",
      costUsd: BILLED,
      unmetered: false,
      model: MODEL,
      pricedBy: "table",
    });
    expect(
      await settle(call.callId, exchange, { ...USED, outputTokens: 41 }),
    ).toEqual({ outcome: "conflict" });
    expect(await settle(call.callId, crypto.randomUUID())).toEqual({
      outcome: "conflict",
    });
    expect(await settle(crypto.randomUUID() as never, exchange)).toEqual({
      outcome: "unknown_call",
    });
  });

  test("an unmetered connection's call is billed nothing, says so on a replay, and takes its list price from the agent's budget", async () => {
    const { agentId } = await agentOf();
    const result = await issue(
      agentId,
      person(crypto.randomUUID()),
      "conn-local",
    );
    if (result.outcome !== "issued") throw new Error(result.outcome);
    const exchange = crypto.randomUUID();
    await grant(result.token, exchange);
    // Held at the list price too, so calls in flight together stay under it.
    expect(await accountOf(agentId)).toMatchObject({
      reservedCostUsd: RESERVE.costUsd,
      spentCostUsd: 0,
    });
    const report = () =>
      store().settleAtomic({
        callId: result.callId,
        exchangeId: exchange,
        usage: USED,
        priceFor: (call) => chargeSettledUsage(USED, call),
      });
    expect(await report()).toEqual({
      outcome: "settled",
      costUsd: 0,
      unmetered: true,
      model: MODEL,
      pricedBy: "unmetered",
    });
    expect(await report()).toEqual({
      outcome: "already_settled",
      costUsd: 0,
      unmetered: true,
      model: MODEL,
      pricedBy: "unmetered",
    });
    // 900 tokens in at $1 and 40 out at $5 per million.
    expect(await accountOf(agentId)).toMatchObject({
      reservedCostUsd: 0,
      spentCostUsd: 0.0011,
      spentConvertedUsd: 0.0011,
    });
    expect((await callOf(result.callId))?.costUsd).toBe(0);
  });

  /** A team's row an earlier release saved. */
  const oldTeamBudget = (teamId: string) =>
    db.insert(budgetLimits).values({
      workspaceId: WORKSPACE,
      subject: "team",
      subjectId: teamId,
      costUsd: 10,
    });

  test("an agent with no budget is refused its own call and a person's alike, and a team's budget is not it", async () => {
    const { agentId, teamId } = await agentOf();
    await oldTeamBudget(teamId);
    // Its budget row gone is what an agent no owner set one for has.
    await db.delete(budgetLimits).where(eq(budgetLimits.subjectId, agentId));
    for (const root of [
      { kind: "none" } as const,
      person(crypto.randomUUID()),
    ]) {
      expect(await issue(agentId, root)).toEqual({
        outcome: "refused",
        rootKind: root.kind,
        accountId: expect.any(String),
        by: "budget",
      });
    }
    expect(await db.select().from(conversationCalls)).toEqual([]);
    await saveBudgetLimit(
      db,
      WORKSPACE,
      { kind: "agent", agentId },
      { costUsd: 10 },
    );
    // The first call after a budget is set goes, with nothing to wait for.
    await issued(agentId, person(crypto.randomUUID()));
    const own = await issued(agentId, { kind: "none" });
    expect(await callOf(own.callId)).toMatchObject({
      rootKind: "none",
      requesterUserId: null,
    });
    // The person's call and the agent's own, on the one account.
    expect(await accountOf(agentId)).toMatchObject({
      ownerKind: "agent",
      reservedTokens: RESERVE.tokens * 2,
    });
    expect(await accountOf(teamId)).toBeUndefined();
  });

  test("an agent's budget cleared: its M1 call is refused, though its team has a budget", async () => {
    const { agentId, teamId } = await agentOf();
    await oldTeamBudget(teamId);
    const agent = { kind: "agent", agentId } as const;
    await saveBudgetLimit(db, WORKSPACE, agent, { costUsd: 5 });
    await saveBudgetLimit(db, WORKSPACE, agent, { costUsd: 0 });
    expect(
      await issue(agentId, { kind: "none" }, CONNECTION, { callClass: "m1" }),
    ).toMatchObject({ outcome: "refused", by: "budget" });
  });

  test("the agent's account at 80% of its budget refuses the agent's own call, not a person's, a key's or a Slack bot's; at 100% all of them", async () => {
    const { agentId } = await agentOf();
    await saveBudgetLimit(
      db,
      WORKSPACE,
      { kind: "agent", agentId },
      { costUsd: RESERVE.costUsd * 100 },
    );
    const agentKey: BudgetRoot = {
      kind: "key",
      keyKind: "agent",
      createdByUserId: null,
    };
    const asked: BudgetRoot[] = [
      person(crypto.randomUUID()),
      {
        kind: "key",
        keyKind: "personal",
        createdByUserId: crypto.randomUUID(),
      },
      agentKey,
      { kind: "slack_bot" },
    ];
    await issued(agentId, agentKey);
    const useAt = (percent: number) =>
      db
        .update(budgetAccounts)
        .set({ spentCostUsd: RESERVE.costUsd * (percent - 1) })
        .where(eq(budgetAccounts.ownerId, agentId));
    // Spent and held to just under 79% with the new reserve: issued.
    await useAt(78);
    expect((await issue(agentId, { kind: "none" })).outcome).toBe("issued");
    await useAt(79);
    expect(await issue(agentId, { kind: "none" })).toMatchObject({
      outcome: "refused",
      rootKind: "none",
    });
    const outcomes = async (roots: BudgetRoot[]) => {
      const each: string[] = [];
      for (const root of roots) each.push((await issue(agentId, root)).outcome);
      return each;
    };
    expect(await outcomes(asked)).toEqual([
      "issued",
      "issued",
      "issued",
      "issued",
    ]);
    await useAt(100);
    expect(await outcomes([{ kind: "none" }, ...asked])).toEqual([
      "refused",
      "refused",
      "refused",
      "refused",
      "refused",
    ]);
  });

  test("an agent whose team is archived: a key's call is counted on the agent's account", async () => {
    const { agentId } = await agentOf({ teamArchived: true });
    await issued(agentId, {
      kind: "key",
      keyKind: "agent",
      createdByUserId: null,
    });
    expect(await accountOf(agentId)).toMatchObject({
      ownerKind: "agent",
      reservedTokens: RESERVE.tokens,
    });
  });

  test("a personal key and an agent key are both charged to the agent as a key, the maker kept on the call", async () => {
    const { agentId, teamId } = await agentOf();
    const maker = crypto.randomUUID();
    const personal = await issued(agentId, {
      kind: "key",
      keyKind: "personal",
      createdByUserId: maker,
    });
    expect(await callOf(personal.callId)).toMatchObject({
      rootKind: "key",
      requesterUserId: maker,
    });
    const agentKey = await issued(agentId, {
      kind: "key",
      keyKind: "agent",
      createdByUserId: null,
    });
    expect(await callOf(agentKey.callId)).toMatchObject({
      rootKind: "key",
      requesterUserId: null,
    });
    expect(await accountOf(agentId)).toMatchObject({
      ownerKind: "agent",
      reservedTokens: RESERVE.tokens * 2,
    });
    expect(await accountOf(maker)).toBeUndefined();
    expect(await accountOf(teamId)).toBeUndefined();
  });

  test("an unknown or deleted agent, or a connection that serves no Messages, gets nothing", async () => {
    expect(
      await issue(crypto.randomUUID(), person(crypto.randomUUID())),
    ).toEqual({ outcome: "unknown_agent" });
    const { agentId } = await agentOf();
    expect(
      await issue(agentId, person(crypto.randomUUID()), "conn-gone"),
    ).toEqual({ outcome: "unavailable", reason: "connection_missing" });
    await db
      .update(agents)
      .set({ status: "archived", deletedAt: new Date(), deletedBy: agentId })
      .where(eq(agents.id, agentId));
    expect(await issue(agentId, person(crypto.randomUUID()))).toEqual({
      outcome: "unknown_agent",
    });
    expect(await db.select().from(budgetReservations)).toEqual([]);
  });
});

describe("a conversation call's token running out", () => {
  test("a call in flight past the lease with no report is unknown and still held; a late report settles it", async () => {
    const { agentId } = await agentOf();
    const userId = crypto.randomUUID();
    const call = await issued(agentId, person(userId));
    const exchange = crypto.randomUUID();
    await grant(call.token, exchange);
    // Within the lease: left in flight.
    expect(await store().markUnknown({ limit: 10, dryRun: false })).toEqual({
      unknown: 0,
    });
    await db
      .update(conversationCalls)
      .set({
        startedAt: sql`clock_timestamp() - interval '301 seconds'`,
        expiresAt: sql`clock_timestamp() - interval '181 seconds'`,
      })
      .where(eq(conversationCalls.id, call.callId as never));
    expect(await store().markUnknown({ limit: 10, dryRun: true })).toEqual({
      unknown: 1,
    });
    expect((await callOf(call.callId))?.unknownAt).toBeNull();
    // Before, nothing marked it. The states stay in_flight and reserved, so
    // an older image settles it as before.
    expect(await store().markUnknown({ limit: 10, dryRun: false })).toEqual({
      unknown: 1,
    });
    expect(await callOf(call.callId)).toMatchObject({
      state: "in_flight",
      unknownAt: expect.any(Date),
    });
    expect(await reservationOf(call.callId)).toMatchObject({
      state: "reserved",
      unknownAt: expect.any(Date),
    });
    expect(await accountOf(agentId)).toMatchObject({
      reservedTokens: RESERVE.tokens,
      spentTokens: 0,
    });
    expect(await store().releaseExpired({ limit: 10, dryRun: false })).toEqual({
      released: 0,
    });
    expect(await store().markUnknown({ limit: 10, dryRun: false })).toEqual({
      unknown: 0,
    });
    expect((await settle(call.callId, exchange)).outcome).toBe("settled");
    expect(await callOf(call.callId)).toMatchObject({
      state: "settled",
      unknownAt: null,
    });
    expect(await reservationOf(call.callId)).toMatchObject({
      state: "settled",
      unknownAt: null,
    });
    expect(await accountOf(agentId)).toMatchObject({
      reservedTokens: 0,
      spentTokens: reservationTokens(USED),
    });
  });
});

describe("the account after any order of issues, grants, reports, give-ups and sweeps", () => {
  // What a call holds and each report charges, written out: micro-USD at
  // the ledger's scale, and tokens. 256 tokens of claude-haiku-4-5 hold
  // 4,352 tokens.
  const HOLD = { micros: 56_832, tokens: 4_352 };
  const USES = {
    a: { usage: USED, costUsd: 0.0021, micros: 2_100, tokens: 940 },
    b: {
      usage: { ...USED, outputTokens: 200 },
      costUsd: 0.0035,
      micros: 3_500,
      tokens: 1_100,
    },
  } as const;
  type Use = keyof typeof USES;
  type Class = "m1" | "m2" | "summary";
  type Command =
    | { op: "issue"; cls: Class }
    | { op: "grant" | "giveUp" | "expire" | "stale"; n: number; pick?: true }
    | { op: "report"; n: number; use: Use; pick?: true }
    | { op: "releaseExpired" | "markUnknown" | "sweep" }
    | { op: "again" };
  type Amount = { micros: number; tokens: number };
  type Final = { spent: Amount; held: Amount };

  // The reference model: each call this run issued, by its order.
  type Call = {
    cls: Class;
    state: "reserved" | "in_flight" | "released" | "timed_out" | "settled";
    expired: boolean;
    stale: boolean;
    unknown: boolean;
    use: Use | null;
  };
  function modelOf(limit: number) {
    const calls = new Map<number, Call>();
    // The issues that got a call, by the request: again, it is the same key.
    const issuedBy = new WeakSet<Command>();
    const all = () => [...calls.values()];
    // Counted by the call limits: an unexpired token, or a call in flight.
    const placed = (c: Call) =>
      (c.state === "reserved" && !c.expired) || c.state === "in_flight";
    const holds = (c: Call) =>
      c.state === "reserved" ||
      c.state === "in_flight" ||
      c.state === "timed_out";
    const spent = (): Amount =>
      all().reduce(
        (sum, c) =>
          c.use === null
            ? sum
            : {
                micros: sum.micros + USES[c.use].micros,
                tokens: sum.tokens + USES[c.use].tokens,
              },
        { micros: 0, tokens: 0 },
      );
    const held = (): Amount => {
      const n = all().filter(holds).length;
      return { micros: n * HOLD.micros, tokens: n * HOLD.tokens };
    };
    const where = (pick: (c: Call) => boolean) =>
      [...calls].filter(([, c]) => pick(c));
    function step(command: Exclude<Command, { op: "again" }>): unknown {
      switch (command.op) {
        case "issue": {
          if (issuedBy.has(command)) return { outcome: "already_issued" };
          const inProgress = all().filter(placed);
          if (command.cls === "m1" && inProgress.some((c) => c.cls === "m1")) {
            return { outcome: "concurrency_limited", limit: "channel" };
          }
          // How many of one agent's calls are at once is not counted.
          const sum = spent().micros + held().micros + HOLD.micros;
          if (sum >= limit) return { outcome: "refused" };
          issuedBy.add(command);
          calls.set(calls.size, {
            cls: command.cls,
            state: "reserved",
            expired: false,
            stale: false,
            unknown: false,
            use: null,
          });
          return { outcome: "issued" };
        }
        case "releaseExpired": {
          const due = where((c) => c.state === "reserved" && c.expired);
          for (const [, c] of due) c.state = "released";
          return { released: due.length };
        }
        case "markUnknown": {
          const due = where(
            (c) => c.state === "in_flight" && c.stale && !c.unknown,
          );
          for (const [, c] of due) c.unknown = true;
          return { unknown: due.length };
        }
        case "sweep": {
          const due = where((c) => c.state === "in_flight" && c.stale);
          for (const [, c] of due)
            Object.assign(c, { state: "timed_out", unknown: true });
          return { timedOut: due.map(([n]) => n) };
        }
      }
      const c = calls.get(command.n) as Call;
      switch (command.op) {
        case "grant":
          if (
            c.expired ||
            !(c.state === "reserved" || c.state === "in_flight")
          ) {
            return "invalid_token";
          }
          if (c.state === "reserved")
            Object.assign(c, { state: "in_flight", stale: false });
          return "ok";
        case "report":
          if (c.state === "settled") {
            return c.use === command.use ? "already_settled" : "conflict";
          }
          // Never bound to the exchange it names.
          if (c.state === "reserved" || c.state === "released")
            return "conflict";
          Object.assign(c, {
            state: "settled",
            use: command.use,
            unknown: false,
          });
          return "settled";
        case "giveUp":
          if (c.state === "in_flight") {
            Object.assign(c, { state: "timed_out", unknown: true });
            return "timed_out";
          }
          if (c.state !== "reserved") return "ended";
          c.state = "released";
          return "released";
        case "expire":
          c.expired = true;
          return undefined;
        case "stale":
          if (c.state === "in_flight") c.stale = true;
          return undefined;
      }
    }
    return { calls, spent, held, step };
  }

  // A generated command picks its call among those the run issued (see
  // targetOf); an example names it.
  const n = fc.integer({ min: 0, max: 7 });
  const pick = fc.constant(true as const);
  const issue_: fc.Arbitrary<Command> = fc.record({
    op: fc.constant("issue" as const),
    cls: fc.constantFrom<Class>("m1", "m1", "m2", "summary"),
  });
  const command: fc.Arbitrary<Command> = fc.oneof(
    { weight: 4, arbitrary: issue_ },
    {
      weight: 4,
      arbitrary: fc.record({ op: fc.constant("grant" as const), n, pick }),
    },
    {
      weight: 3,
      arbitrary: fc.record({ op: fc.constant("giveUp" as const), n, pick }),
    },
    {
      weight: 3,
      arbitrary: fc.record({
        op: fc.constant("report" as const),
        n,
        use: fc.constantFrom<Use>("a", "a", "b"),
        pick,
      }),
    },
    {
      weight: 2,
      arbitrary: fc.record({
        op: fc.constantFrom("expire" as const, "stale" as const),
        n,
        pick,
      }),
    },
    {
      weight: 3,
      arbitrary: fc.record({
        op: fc.constantFrom(
          "releaseExpired" as const,
          "markUnknown" as const,
          "sweep" as const,
        ),
      }),
    },
    { weight: 3, arbitrary: fc.constant({ op: "again" as const }) },
  );
  // A few issues first, so the rest has calls to act on, and an M1 last,
  // which no ended call may keep out; 12 at most.
  const commands = fc
    .array(issue_, { minLength: 1, maxLength: 4 })
    .chain((first) =>
      fc
        .array(command, { minLength: 5, maxLength: 11 - first.length })
        .map((rest): Command[] => [
          ...first,
          ...rest,
          { op: "issue", cls: "m1" },
        ]),
    );

  test("the account's spend is its settled calls' sum, an ended call holds no place, and a report again changes nothing", async () => {
    // Limits in micro-USD, a reserve holding 56,832: one that is never
    // reached, one with room for two reserves and one with room for three.
    const [never, two, three] = [1e12, 150_000, 200_000];
    const examples: [number, Command[], Final | undefined][] = [
      [
        two,
        [
          { op: "issue", cls: "m1" },
          { op: "issue", cls: "m1" },
          { op: "grant", n: 0 },
          // Given up in flight: its place is free, its reserve still held.
          { op: "giveUp", n: 0 },
          { op: "issue", cls: "m1" },
          { op: "report", n: 0, use: "a" },
          { op: "again" },
          { op: "issue", cls: "m2" },
          // 2,100 spent, 113,664 held and 56,832 more pass 150,000: refused.
          { op: "issue", cls: "m2" },
          { op: "expire", n: 1 },
          { op: "grant", n: 1 },
          { op: "releaseExpired" },
          { op: "issue", cls: "m2" },
        ],
        {
          spent: { micros: 2_100, tokens: 940 },
          held: { micros: 113_664, tokens: 8_704 },
        },
      ],
      [
        never,
        [
          { op: "issue", cls: "summary" },
          { op: "grant", n: 0 },
          { op: "stale", n: 0 },
          { op: "markUnknown" },
          { op: "issue", cls: "m2" },
          { op: "issue", cls: "m2" },
          { op: "issue", cls: "m1" },
          // Four in progress, one of unknown end among them; a fifth goes.
          { op: "issue", cls: "m2" },
          { op: "sweep" },
          { op: "issue", cls: "m2" },
          { op: "report", n: 0, use: "b" },
          { op: "grant", n: 3 },
        ],
        {
          spent: { micros: 3_500, tokens: 1_100 },
          held: { micros: 284_160, tokens: 21_760 },
        },
      ],
    ];
    await assertProperty(
      fc.asyncProperty(
        fc.constantFrom(never, never, two, three),
        commands,
        fc.constant<Final | undefined>(undefined),
        async (limit, commands, final) => {
          // What earlier runs left stale or expired is swept now, so this
          // run's passes count only its own.
          await store().timeOutStale({ limit: 100, dryRun: false });
          await store().releaseExpired({ limit: 100, dryRun: false });
          await store().markUnknown({ limit: 100, dryRun: false });
          const { agentId } = await agentOf();
          const userId = crypto.randomUUID();
          await saveBudgetLimit(
            db,
            WORKSPACE,
            { kind: "agent", agentId },
            { costUsd: limit / 1e6 },
          );
          const issuedCalls: {
            callId: string;
            token: string;
            exchange: string;
          }[] = [];
          const model = modelOf(limit);
          const callOfIndex = (index: number) =>
            issuedCalls[index] as (typeof issuedCalls)[number];
          const ofCall = (callId: string) =>
            eq(conversationCalls.id, callId as never);
          const keys = new WeakMap<Command, ReturnType<typeof keyOf>>();

          async function run(c: Exclude<Command, { op: "again" }>) {
            switch (c.op) {
              case "issue": {
                const callKey = keys.get(c) ?? keyOf(c.cls);
                keys.set(c, callKey);
                const result = await issue(
                  agentId,
                  person(userId),
                  CONNECTION,
                  {
                    callClass: c.cls,
                    callKey,
                  },
                );
                if (result.outcome === "issued") {
                  issuedCalls.push({
                    callId: result.callId,
                    token: result.token,
                    exchange: crypto.randomUUID(),
                  });
                  return { outcome: result.outcome };
                }
                return result.outcome === "concurrency_limited"
                  ? { outcome: result.outcome, limit: result.limit }
                  : { outcome: result.outcome };
              }
              case "releaseExpired":
                return store().releaseExpired({ limit: 10, dryRun: false });
              case "markUnknown":
                return store().markUnknown({ limit: 10, dryRun: false });
              case "sweep": {
                const swept = await store().timeOutStale({
                  limit: 10,
                  dryRun: false,
                });
                return {
                  timedOut: swept.timedOut
                    .map((row) =>
                      issuedCalls.findIndex(
                        (call) => call.callId === row.callId,
                      ),
                    )
                    .sort(),
                };
              }
            }
            const call = callOfIndex(c.n);
            switch (c.op) {
              case "grant":
                return (await grant(call.token, call.exchange)).outcome;
              case "report":
                return (
                  await store().settleAtomic({
                    callId: call.callId as never,
                    exchangeId: call.exchange,
                    usage: USES[c.use].usage,
                    priceFor: () => ({
                      costUsd: USES[c.use].costUsd,
                      pricedBy: "table",
                    }),
                  })
                ).outcome;
              case "giveUp":
                return (
                  await store().giveUpAtomic({ callId: call.callId as never })
                ).outcome;
              case "expire":
                await db
                  .update(conversationCalls)
                  .set({
                    expiresAt: sql`clock_timestamp() - interval '1 second'`,
                  })
                  .where(ofCall(call.callId));
                return undefined;
              case "stale":
                await db
                  .update(conversationCalls)
                  .set({
                    startedAt: sql`clock_timestamp() - interval '400 seconds'`,
                  })
                  .where(
                    and(
                      ofCall(call.callId),
                      eq(conversationCalls.state, "in_flight"),
                    ),
                  );
                return undefined;
            }
          }

          // The account, the agent's calls and their reservations, as amounts.
          async function amounts() {
            const account = await accountOf(agentId);
            const rows = await db
              .select()
              .from(conversationCalls)
              .where(eq(conversationCalls.agentId, agentId));
            const ids = rows.map((row) => row.id as string);
            const reservations =
              ids.length === 0
                ? []
                : await db
                    .select()
                    .from(budgetReservations)
                    .where(inArray(budgetReservations.callId, ids));
            const micros = (usd: number | null | undefined) =>
              Math.round((usd ?? 0) * 1e6);
            const sum = <T>(
              list: T[],
              pick: (row: T) => [number | null, number | null],
            ) =>
              list.reduce(
                (total, row) => {
                  const [usd, tokens] = pick(row);
                  return {
                    micros: total.micros + micros(usd),
                    tokens: total.tokens + (tokens ?? 0),
                  };
                },
                { micros: 0, tokens: 0 },
              );
            const reservationOf = (callId: string) =>
              reservations.find((row) => row.callId === callId);
            return {
              spent: {
                micros: micros(account?.spentCostUsd),
                tokens: account?.spentTokens ?? 0,
              },
              held: {
                micros: micros(account?.reservedCostUsd),
                tokens: account?.reservedTokens ?? 0,
              },
              callsSum: sum(rows, (row) => [row.costUsd, row.tokens]),
              settledSum: sum(
                reservations.filter((row) => row.state === "settled"),
                (row) => [row.settledCostUsd, row.settledTokens],
              ),
              reservedSum: sum(
                reservations.filter((row) => row.state === "reserved"),
                (row) => [row.costUsd, row.tokens],
              ),
              calls: Object.fromEntries(
                rows.map((row) => [
                  issuedCalls.findIndex((call) => call.callId === row.id),
                  [
                    row.state,
                    reservationOf(row.id)?.state,
                    row.unknownAt !== null,
                    reservationOf(row.id)?.unknownAt !== null,
                  ],
                ]),
              ),
            };
          }

          // A picking command's even n picks among the calls it can act
          // on, if any; an odd one among all.
          const fits: Record<string, (call: Call) => boolean> = {
            grant: (call) => call.state === "reserved",
            report: (call) =>
              call.state !== "reserved" && call.state !== "released",
            giveUp: (call) => call.state === "in_flight",
            stale: (call) => call.state === "in_flight",
            expire: (call) => call.state === "reserved",
          };
          function targetOf(op: string, k: number): number {
            const all = [...model.calls.keys()];
            const fit = all.filter((i) =>
              fits[op]?.(model.calls.get(i) as Call),
            );
            const from = k % 2 === 0 && fit.length > 0 ? fit : all;
            return from[Math.floor(k / 2) % from.length] as number;
          }

          let last: Exclude<Command, { op: "again" }> | undefined;
          for (const next of commands) {
            const picked = next.op === "again" ? last : next;
            if (picked === undefined) continue;
            if ("n" in picked && model.calls.size === 0) continue;
            if ("n" in picked && !picked.pick && !model.calls.has(picked.n)) {
              continue;
            }
            let c = picked;
            if ("n" in picked && picked.pick) {
              const { pick: _pick, ...named } = picked;
              c = { ...named, n: targetOf(picked.op, picked.n) };
            }
            const before = next.op === "again" ? await amounts() : null;
            const want = model.step(c);
            const got: unknown = await run(c);
            expect({ c, got }).toEqual({ c, got: want });
            const now = await amounts();
            // (a) no use goes missing: the account's spend is the calls'
            // settled sum, on the calls and on their reservations
            expect(now.spent).toEqual(model.spent());
            expect(now.callsSum).toEqual(now.spent);
            expect(now.settledSum).toEqual(now.spent);
            // (b) what it holds is the reserves of calls not ended, a
            // timed-out one of unknown end included
            expect(now.held).toEqual(model.held());
            expect(now.reservedSum).toEqual(now.held);
            expect(now.calls).toEqual(
              Object.fromEntries(
                [...model.calls].map(([index, call]) => [
                  index,
                  [
                    call.state,
                    call.state === "released" || call.state === "settled"
                      ? call.state
                      : "reserved",
                    call.unknown,
                    call.unknown,
                  ],
                ]),
              ),
            );
            // (c) the same call again changes no amount
            if (before !== null) expect(now).toEqual(before);
            last = c;
          }
          if (final !== undefined) {
            expect({ spent: model.spent(), held: model.held() }).toEqual(final);
          }
        },
      ),
      { runs: 30, examples },
    );
  }, 15_000);
});

describe("what a conversation call is for", () => {
  test("a call records its conversation, topic, class, release, key and attempt", async () => {
    const { agentId, conversationId } = await agentOf();
    const topicId = await topicOf(agentId, conversationId);
    const callKey = keyOf("summary");
    const call = await issued(agentId, person(crypto.randomUUID()), {
      topicId,
      callClass: "summary",
      releaseId: "release-1",
      callKey,
      attempt: 1,
    });
    expect(await callOf(call.callId)).toMatchObject({
      conversationId,
      topicId,
      callClass: "summary",
      releaseId: "release-1",
      callKey,
      attempt: 1,
    });
  });

  test("a retry under the same key takes the next attempt, held and settled on its own", async () => {
    const { agentId } = await agentOf();
    const userId = crypto.randomUUID();
    const callKey = keyOf();
    const first = await issued(agentId, person(userId), { callKey });
    const retry = await issued(agentId, person(userId), {
      callKey,
      attempt: 2,
    });
    expect(await accountOf(agentId)).toMatchObject({
      reservedTokens: RESERVE.tokens * 2,
    });
    const used = [10, 20].map((outputTokens) => ({ ...USED, outputTokens }));
    for (const [index, call] of [first, retry].entries()) {
      const exchange = crypto.randomUUID();
      await grant(call.token, exchange);
      expect(
        (await settle(call.callId, exchange, used[index] as ProviderUsage))
          .outcome,
      ).toBe("settled");
      expect(await reservationOf(call.callId)).toMatchObject({
        state: "settled",
        settledTokens: reservationTokens(used[index] as ProviderUsage),
      });
    }
    expect(await callOf(retry.callId)).toMatchObject({ callKey, attempt: 2 });
    expect(await accountOf(agentId)).toMatchObject({
      reservedTokens: 0,
      spentTokens: used.reduce(
        (total, usage) => total + reservationTokens(usage),
        0,
      ),
    });
  });

  test("another agent's conversation, or another conversation's topic, gets nothing", async () => {
    const { agentId, conversationId } = await agentOf();
    const other = await agentOf();
    const othersTopic = await topicOf(other.agentId, other.conversationId);
    expect(
      await issue(agentId, person(crypto.randomUUID()), CONNECTION, {
        conversationId: other.conversationId,
      }),
    ).toEqual({ outcome: "unknown_conversation" });
    expect(
      await issue(agentId, person(crypto.randomUUID()), CONNECTION, {
        conversationId,
        topicId: othersTopic,
      }),
    ).toEqual({ outcome: "unknown_conversation" });
    expect(await db.select().from(conversationCalls)).toEqual([]);
    expect(await db.select().from(budgetReservations)).toEqual([]);
  });

  test("a key of another class, or an attempt below 1, is refused before anything is written", async () => {
    const { agentId } = await agentOf();
    await expect(
      issue(agentId, person(crypto.randomUUID()), CONNECTION, {
        callClass: "m2",
        callKey: keyOf("m1"),
      }),
    ).rejects.toThrow(RangeError);
    await expect(
      issue(agentId, person(crypto.randomUUID()), CONNECTION, { attempt: 0 }),
    ).rejects.toThrow(RangeError);
    expect(await db.select().from(conversationCalls)).toEqual([]);
  });

  test("the table holds the columns to each other: a keyed row has a conversation, a keyless row nothing", async () => {
    const { agentId, conversationId } = await agentOf();
    const old = await issuedByOlderImage(agentId, crypto.randomUUID());
    const set = async (values: Record<string, unknown>) => {
      await db
        .update(conversationCalls)
        .set(values)
        .where(eq(conversationCalls.id, old.callId));
    };
    await expect(set({ callKey: keyOf(), attempt: 1 })).rejects.toThrow();
    await expect(set({ conversationId })).rejects.toThrow();
    await expect(
      set({
        conversationId,
        callClass: "m2",
        callKey: keyOf("m1"),
        attempt: 1,
      }),
    ).rejects.toThrow();
    await expect(
      set({
        conversationId,
        callClass: "m1",
        callKey: keyOf("m1"),
        attempt: 0,
      }),
    ).rejects.toThrow();
    await set({
      conversationId,
      callClass: "m1",
      callKey: keyOf("m1"),
      attempt: 1,
    });
  });
});

/**
 * What an image from before migration 0340 writes on an issue: the
 * reservation, held on the person's account as that image chose it, and the
 * call's row with the columns it knew, none of the new.
 */
async function issuedByOlderImage(agentId: string, userId: string) {
  const callId = conversationCallIdSchema.parse(crypto.randomUUID());
  const token = `${CONVERSATION_CALL_TOKEN_PREFIX}${crypto.randomUUID()}`;
  const hash = Buffer.from(hashConversationCallToken(token)).toString("hex");
  await db.transaction(async (tx) => {
    await lockBudgetCall(tx, callId);
    const reserved = await reserveBudgetIn(tx, {
      callId,
      workspaceId: WORKSPACE,
      choice: { rootKind: "user", owner: { kind: "user", userId } },
      reserve: RESERVE,
      unmetered: false,
    });
    if (reserved.outcome !== "reserved") throw new Error(reserved.outcome);
    await tx.execute(sql`
      INSERT INTO conversation_calls (id, workspace_id, agent_id, token_hash,
        root_kind, requester_user_id, connection_id, path, model, max_tokens,
        max_request_bytes, expires_at)
      VALUES (${callId}, ${WORKSPACE}, ${agentId}, decode(${hash}, 'hex'),
        'user', ${userId}, ${CONNECTION}, '/v1/messages', ${MODEL},
        ${LIMITS.maxTokens}, ${LIMITS.maxRequestBytes},
        clock_timestamp() + interval '2 minutes')`);
  });
  return { callId, token };
}

describe("rows an older image issued, beside keyed ones", () => {
  test("an older image's call is granted, settled and released as before, on the person's account it was held on", async () => {
    const { agentId } = await agentOf();
    const userId = crypto.randomUUID();
    const keyed = await issued(agentId, person(userId));
    const old = await issuedByOlderImage(agentId, userId);
    const unused = await issuedByOlderImage(agentId, userId);
    expect(await callOf(old.callId)).toMatchObject({
      conversationId: null,
      topicId: null,
      callClass: null,
      releaseId: null,
      callKey: null,
      attempt: null,
    });
    for (const call of [keyed, old]) {
      const exchange = crypto.randomUUID();
      expect((await grant(call.token, exchange)).outcome).toBe("ok");
      expect((await settle(call.callId, exchange)).outcome).toBe("settled");
    }
    await db
      .update(conversationCalls)
      .set({ expiresAt: sql`clock_timestamp() - interval '1 second'` })
      .where(eq(conversationCalls.id, unused.callId));
    expect(await store().releaseExpired({ limit: 10, dryRun: false })).toEqual({
      released: 1,
    });
    // The older image's two calls: one spent, one given back.
    expect(await accountOf(userId)).toMatchObject({
      ownerKind: "user",
      reservedTokens: 0,
      spentTokens: reservationTokens(USED),
    });
    // The keyed call alone.
    expect(await accountOf(agentId)).toMatchObject({
      ownerKind: "agent",
      reservedTokens: 0,
      spentTokens: reservationTokens(USED),
    });
  });

  test("an older image's call in flight past the lease is marked unknown, and a late report settles it", async () => {
    const { agentId } = await agentOf();
    const userId = crypto.randomUUID();
    const old = await issuedByOlderImage(agentId, userId);
    const exchange = crypto.randomUUID();
    await grant(old.token, exchange);
    await db
      .update(conversationCalls)
      .set({ startedAt: sql`clock_timestamp() - interval '301 seconds'` })
      .where(eq(conversationCalls.id, old.callId));
    expect(await store().markUnknown({ limit: 10, dryRun: false })).toEqual({
      unknown: 1,
    });
    expect((await settle(old.callId, exchange)).outcome).toBe("settled");
    expect(await accountOf(userId)).toMatchObject({
      ownerKind: "user",
      reservedTokens: 0,
      spentTokens: reservationTokens(USED),
    });
    expect(await accountOf(agentId)).toBeUndefined();
  });
});

test("the buffer drops the last input of a topic a call names: the topic goes, the call stays with no topic", async () => {
  const { agentId, conversationId } = await agentOf();
  const topicId = await topicOf(agentId, conversationId);
  const inputId = crypto.randomUUID();
  await db.insert(conversationInputs).values({
    id: inputId,
    workspaceId: WORKSPACE,
    agentId,
    topicId,
    seq: 1,
    slackTeamId: TEAM,
    slackChannelId: `C${agentId.slice(0, 8)}`,
    slackTs: "100.000001",
    requesterKind: "slack_user",
    requesterId: "U0PERSON",
    body: "unheard",
    bufferExpiresAt: new Date(Date.now() + 60_000),
  });
  const callKey = keyOf();
  const call = await issued(agentId, person(crypto.randomUUID()), {
    topicId,
    callKey,
  });
  // The foreign keys' actions run from here on.
  await client.exec("SET session_replication_role = origin");
  expect(await db.transaction((tx) => dropBufferedInputs(tx, [inputId]))).toBe(
    1,
  );
  expect(
    await db
      .select()
      .from(conversationTopics)
      .where(eq(conversationTopics.id, topicId)),
  ).toEqual([]);
  expect(await callOf(call.callId)).toMatchObject({
    state: "reserved",
    conversationId,
    topicId: null,
    callClass: "m2",
  });
  // Sent again after its topic went: still the one call.
  expect(
    await issue(agentId, person(crypto.randomUUID()), CONNECTION, {
      topicId,
      callKey,
    }),
  ).toEqual({ outcome: "already_issued" });
  expect(await db.select().from(budgetReservations)).toHaveLength(1);
});

describe("a conversation call's concurrency limits", () => {
  const limitOf = (result: Awaited<ReturnType<typeof issue>>) =>
    result.outcome === "concurrency_limited" ? result.limit : result.outcome;

  test("each key at its limit refuses the next call by name, with nothing held", async () => {
    const { agentId, conversationId } = await agentOf();
    const reservations = async () =>
      (await db.select().from(budgetReservations)).length;
    // Channel: one M1 at a time; a summary beside it is not counted.
    await issued(agentId, person(crypto.randomUUID()), { callClass: "m1" });
    const held = await reservations();
    expect(
      limitOf(
        await issue(agentId, person(crypto.randomUUID()), CONNECTION, {
          callClass: "m1",
        }),
      ),
    ).toBe("channel");
    expect(await reservations()).toBe(held);
    await issued(agentId, person(crypto.randomUUID()), {
      callClass: "summary",
    });
    // Topic: one call at a time; another topic is its own.
    const topicId = await topicOf(agentId, conversationId);
    await issued(agentId, person(crypto.randomUUID()), { topicId });
    expect(
      limitOf(
        await issue(agentId, person(crypto.randomUUID()), CONNECTION, {
          topicId,
        }),
      ),
    ).toBe("topic");
    // Person: not counted on their own; a sixth call of one person goes.
    const userId = crypto.randomUUID();
    const other = await agentOf();
    for (let i = 0; i < 3; i++) await issued(other.agentId, person(userId));
    await issued(agentId, person(userId));
    await issued(agentId, person(userId));
    await issued(other.agentId, person(userId));
    // Agent: not counted; a ninth call of one agent goes too.
    for (let i = 0; i < 4; i++) {
      await issued(agentId, person(crypto.randomUUID()));
    }
  });

  test("eight calls of one agent of unknown end hold no place of the agent's: a ninth is issued, and the agent is warned of", async () => {
    const { agentId } = await agentOf();
    const inFlight = [];
    for (let i = 0; i < 8; i++) {
      inFlight.push(await issued(agentId, person(crypto.randomUUID())));
    }
    const exchanges = inFlight.map(() => crypto.randomUUID());
    for (const [i, call] of inFlight.entries()) {
      expect((await grant(call.token, exchanges[i] as string)).outcome).toBe(
        "ok",
      );
    }
    await db
      .update(conversationCalls)
      .set({ startedAt: new Date(Date.now() - 86_400_000) })
      .where(
        and(
          eq(conversationCalls.agentId, agentId),
          eq(conversationCalls.state, "in_flight"),
        ),
      );
    expect(
      (await store().markUnknown({ limit: 100, dryRun: false })).unknown,
    ).toBe(8);
    await issued(agentId, person(crypto.randomUUID()));
    expect(await store().unknownByAgent({ atLeast: 4, limit: 10 })).toEqual([
      { workspaceId: WORKSPACE, agentId, unknown: 8 },
    ]);
    expect(await store().unknownByAgent({ atLeast: 9, limit: 10 })).toEqual([]);
  });

  test("a late report of a call of unknown end tells a lease waiting on the slots; a report of a call in flight tells none", async () => {
    const { agentId } = await agentOf();
    const [known, late] = [
      await issued(agentId, person(crypto.randomUUID())),
      await issued(agentId, person(crypto.randomUUID())),
    ];
    const exchanges = [crypto.randomUUID(), crypto.randomUUID()] as const;
    expect((await grant(known.token, exchanges[0])).outcome).toBe("ok");
    expect((await grant(late.token, exchanges[1])).outcome).toBe("ok");
    await db
      .update(conversationCalls)
      .set({ startedAt: new Date(Date.now() - 86_400_000) })
      .where(eq(conversationCalls.id, late.callId));
    expect(
      (await store().markUnknown({ limit: 100, dryRun: false })).unknown,
    ).toBe(1);
    const told: string[] = [];
    const unlisten = await client.listen(
      CONVERSATION_TURN_QUEUE_CHANNEL,
      (payload) => {
        told.push(payload);
      },
    );
    try {
      expect((await settle(known.callId, exchanges[0], USED)).outcome).toBe(
        "settled",
      );
      await client.query("SELECT 1");
      expect(told).toEqual([]);
      expect((await settle(late.callId, exchanges[1], USED)).outcome).toBe(
        "settled",
      );
      // PGlite hands notices over after the statement that committed them.
      await client.query("SELECT 1");
      expect(told).toEqual(["slot_freed"]);
    } finally {
      await unlisten();
    }
  });
});

describe("a conversation call that ended with no report", () => {
  const backdate = (callId: string, seconds: number) =>
    db
      .update(conversationCalls)
      .set({
        startedAt: sql`clock_timestamp() - make_interval(secs => ${seconds})`,
      })
      .where(eq(conversationCalls.id, callId as never));

  test("the sweep times out calls of no turn in flight past the lease, the oldest first and at most its limit; a dry run writes nothing", async () => {
    const { agentId } = await agentOf();
    const oldest = await issued(agentId, person(crypto.randomUUID()), {
      callClass: "m1",
    });
    const older = await issued(agentId, person(crypto.randomUUID()));
    const fresh = await issued(agentId, person(crypto.randomUUID()));
    const exchanges = new Map<string, string>();
    for (const call of [oldest, older, fresh]) {
      const exchange = crypto.randomUUID();
      exchanges.set(call.callId, exchange);
      await grant(call.token, exchange);
    }
    // A process that died mid-call: nothing gave these up.
    await backdate(oldest.callId, 400);
    await backdate(older.callId, 301);
    expect(
      await issue(agentId, person(crypto.randomUUID()), CONNECTION, {
        callClass: "m1",
      }),
    ).toMatchObject({ outcome: "concurrency_limited", limit: "channel" });

    const dry = await store().timeOutStale({ limit: 10, dryRun: true });
    expect(dry.timedOut.map((call) => call.callId)).toEqual([
      oldest.callId,
      older.callId,
    ]);
    expect(dry.timedOut[0]).toEqual({
      callId: oldest.callId,
      workspaceId: WORKSPACE,
      agentId,
      startedAt: expect.any(Date),
    });
    expect((await callOf(oldest.callId))?.state).toBe("in_flight");

    expect(
      (await store().timeOutStale({ limit: 1, dryRun: false })).timedOut.map(
        (call) => call.callId,
      ),
    ).toEqual([oldest.callId]);
    expect((await callOf(oldest.callId))?.state).toBe("timed_out");
    expect((await callOf(older.callId))?.state).toBe("in_flight");
    await issued(agentId, person(crypto.randomUUID()), { callClass: "m1" });

    expect(
      (await store().timeOutStale({ limit: 1, dryRun: false })).timedOut.map(
        (call) => call.callId,
      ),
    ).toEqual([older.callId]);
    expect(await store().timeOutStale({ limit: 10, dryRun: false })).toEqual({
      timedOut: [],
    });
    expect((await callOf(fresh.callId))?.state).toBe("in_flight");
    // A late report settles a swept call once.
    expect(
      (await settle(older.callId, exchanges.get(older.callId) as string))
        .outcome,
    ).toBe("settled");
    expect(
      (await settle(older.callId, exchanges.get(older.callId) as string))
        .outcome,
    ).toBe("already_settled");
    expect((await callOf(older.callId))?.state).toBe("settled");
  });

  test("a turn's call in flight past the lease is not swept: it streams as long as its turn runs", async () => {
    const { agentId } = await agentOf();
    const call = await issued(agentId, person(crypto.randomUUID()));
    await grant(call.token, crypto.randomUUID());
    await backdate(call.callId, 400);
    await db
      .update(conversationCalls)
      .set({ conversationTurnId: crypto.randomUUID() as never })
      .where(eq(conversationCalls.id, call.callId));
    expect(await store().timeOutStale({ limit: 10, dryRun: false })).toEqual({
      timedOut: [],
    });
    expect((await callOf(call.callId))?.state).toBe("in_flight");
  });
});

describe("a grant whose upstream is refused before its token is used", () => {
  // The gateway on the real store; its judgment of the connection's
  // upstream answers as told.
  function gatewayJudging(
    answer: () =>
      | "public"
      | "installation_hosts_pending"
      | "address_not_allowed",
  ) {
    return createWorkerGateway({
      work: {} as never,
      checkpoints: {} as never,
      catalog: {
        connections: {
          [CONNECTION]: {
            ...catalog.connections[CONNECTION],
            network: "public",
          },
        },
        repositories: {},
      } as never,
      meteredCalls: conversationCallGates(store()),
      publicUpstream: {
        judge: async () => {
          const judged = answer();
          return judged === "public" ? { deny: ["api"] } : judged;
        },
      },
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
  }

  test("a one-call token stays unbound: given up it is released, not left as of unknown end, and asked again it is granted", async () => {
    const { agentId } = await agentOf();
    const userId = crypto.randomUUID();
    let answer: ReturnType<Parameters<typeof gatewayJudging>[0]> =
      "address_not_allowed";
    const gateway = gatewayJudging(() => answer);
    const ask = (token: string, exchangeId: string) =>
      gateway.authorizeMeteredCallEgress({
        token,
        exchange_id: exchangeId,
      });

    // Refused for good: the caller gives the call up, and it was never sent.
    const refused = await issued(agentId, person(userId));
    await expect(ask(refused.token, crypto.randomUUID())).rejects.toMatchObject(
      { status: 403, reasonCode: "address_not_allowed" },
    );
    expect(await callOf(refused.callId)).toMatchObject({
      state: "reserved",
      exchangeId: null,
    });
    expect(await store().giveUpAtomic({ callId: refused.callId })).toEqual({
      outcome: "released",
    });
    expect((await callOf(refused.callId))?.state).toBe("released");
    expect(await accountOf(agentId)).toMatchObject({
      reservedTokens: 0,
      reservedCostUsd: 0,
    });

    // Held for the installation's hosts: the proxy's next question for the
    // same exchange is granted.
    answer = "installation_hosts_pending";
    const held = await issued(agentId, person(userId));
    const exchange = crypto.randomUUID();
    await expect(ask(held.token, exchange)).rejects.toMatchObject({
      status: 503,
      reasonCode: "installation_hosts_pending",
    });
    expect(await callOf(held.callId)).toMatchObject({
      state: "reserved",
      exchangeId: null,
    });
    answer = "public";
    expect(await ask(held.token, exchange)).toMatchObject({
      call_id: held.callId,
    });
    expect(await callOf(held.callId)).toMatchObject({
      state: "in_flight",
      exchangeId: exchange,
    });
  });

  test("reading a token's connection binds nothing, and reads none for a token no grant would take", async () => {
    const { agentId } = await agentOf();
    const call = await issued(agentId, person(crypto.randomUUID()));
    const tokenHash = hashConversationCallToken(call.token);
    expect(await store().peekAuthorize({ tokenHash })).toEqual({
      connectionId: CONNECTION,
    });
    expect(await callOf(call.callId)).toMatchObject({
      state: "reserved",
      exchangeId: null,
    });
    // Bound, it is still a call a grant takes: its own exchange's regrant.
    const exchange = crypto.randomUUID();
    await grant(call.token, exchange);
    expect(await store().peekAuthorize({ tokenHash })).toEqual({
      connectionId: CONNECTION,
    });
    await settle(call.callId, exchange);
    expect(await store().peekAuthorize({ tokenHash })).toBeNull();
    expect(
      await store().peekAuthorize({
        tokenHash: hashConversationCallToken("unknown"),
      }),
    ).toBeNull();
  });

  test("reads none for a call of an emergency-stopped workspace, and reads it again once the workspace is on", async () => {
    const { agentId } = await agentOf();
    const call = await issued(agentId, person(crypto.randomUUID()));
    const tokenHash = hashConversationCallToken(call.token);
    // The fixture's agents name a workspace it writes no row for.
    const stopped = (on: boolean) =>
      db.execute(sql`
        INSERT INTO workspaces (id, slug, name, settings)
        VALUES (${WORKSPACE}::uuid, 'calls', 'calls',
          jsonb_build_object('kill_switch', ${on}::boolean))
        ON CONFLICT (id) DO UPDATE SET settings = excluded.settings`);
    await stopped(true);
    expect(await store().peekAuthorize({ tokenHash })).toBeNull();
    await stopped(false);
    expect(await store().peekAuthorize({ tokenHash })).toEqual({
      connectionId: CONNECTION,
    });
  });

  test("reads none for a deleted agent's call, and still reads another agent's", async () => {
    const askedOf = async (agentId: string) => {
      const call = await issued(agentId, person(crypto.randomUUID()));
      const tokenHash = hashConversationCallToken(call.token);
      return async () => (await store().peekAuthorize({ tokenHash })) !== null;
    };
    const { agentId } = await agentOf();
    const deleted = await askedOf(agentId);
    const kept = await askedOf((await agentOf()).agentId);
    expect([await deleted(), await kept()]).toEqual([true, true]);
    await db.execute(sql`
      UPDATE agents SET status = 'archived', deleted_at = now(),
        deleted_by = ${crypto.randomUUID()}::uuid
      WHERE id = ${agentId}::uuid`);
    expect([await deleted(), await kept()]).toEqual([false, true]);
  });
});
