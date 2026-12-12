import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationTopicId,
  type ConversationTurnId,
  conversationCallKeySchema,
  conversationIdSchema,
  conversationRuntimeIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  conversationTurnLeaseIdSchema,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createPostgresConversationCalls,
  createPostgresWorkerUnitOfWork,
  saveBudgetLimit,
} from "@werft-ai/db";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { createLogger, MemoryLogSink } from "@werft-ai/observability";
import {
  type BudgetRoot,
  CONVERSATION_TURN_PERMIT_TOKEN_PREFIX,
  conversationCallGates,
  conversationCallReserve,
  createConversationCalls,
  createWorkerGateway,
  hashConversationCallToken,
} from "@werft-ai/platform";
import { acceptAllCheckpoints } from "@werft-ai/platform/testing/checkpoints";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { TEST_MODEL, testCatalog } from "../../testing/catalog.ts";
import {
  createEgressAuthorizer,
  EGRESS_AUTHORIZER_PATH,
  EGRESS_EXCHANGE_ID_HEADER,
  EGRESS_USAGE_PATH,
} from "./egress-authorizer.ts";

/**
 * A conversation turn's provider calls as the proxy asks for them: each one
 * reserved on the turn's account through the authorizer, the gateway and the
 * store over a migrated database.
 */

// Built here so no literal reads as a credential.
const BEARER = ["conversation", "turn", "authorizer", "bearer"].join("-");
const WORKSPACE = "00000000-0000-4000-8000-0000000000c4";
const MODEL = TEST_MODEL;
const LIMITS = { model: MODEL, maxTokens: 128, maxRequestBytes: 2_048 };
const RESERVE = conversationCallReserve(LIMITS);

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let authorize: (request: Request) => Promise<Response>;
let store: ReturnType<typeof createPostgresConversationCalls>;
let calls: ReturnType<typeof createConversationCalls>;
let logs: MemoryLogSink;
let teamId: string;
let agentId: string;
let conversationId: string;
let connectionId: string;
let catalog: ReturnType<typeof testCatalog>;

beforeEach(async () => {
  client = await migratedPGlite();
  // The agent, its team and its topics alone; their other rows are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema });
  catalog = testCatalog({
    provider: {
      kind: "anthropic",
      endpoint: "https://api.anthropic.invalid",
      auth: {
        kind: "api_key",
        value: "catalog-provider-key",
        ref: { stored: "connection:test-connection" },
      },
    },
    repositories: {},
  });
  connectionId = Object.keys(catalog.connections)[0] ?? "";
  store = createPostgresConversationCalls(db as never);
  logs = new MemoryLogSink();
  authorize = createEgressAuthorizer({
    gateway: createWorkerGateway({
      work: createPostgresWorkerUnitOfWork(db),
      catalog,
      checkpoints: acceptAllCheckpoints,
      meteredCalls: conversationCallGates(store),
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 60_000,
      },
    }),
    logger: createLogger({ sinks: [logs] }),
    token: BEARER,
  });
  calls = createConversationCalls({ store, catalog });
  teamId = crypto.randomUUID();
  agentId = crypto.randomUUID();
  await db
    .insert(schema.memberTeams)
    .values({ id: teamId, workspaceId: WORKSPACE, name: "team" });
  await fixtureAgent(db, {
    id: agentId,
    workspaceId: WORKSPACE,
    managingTeamId: teamId,
    slug: "agent",
    name: "agent",
  });
  conversationId = crypto.randomUUID();
  await db.insert(schema.conversations).values({
    id: conversationId,
    workspaceId: WORKSPACE,
    agentId,
    kind: "channel",
    teamId: "T0TURNS",
    channelId: "C0TURNS",
  });
});

afterEach(async () => {
  await client.close();
});

async function newTopic(): Promise<ConversationTopicId> {
  const id = conversationTopicIdSchema.parse(crypto.randomUUID());
  await db.insert(schema.conversationTopics).values({
    id,
    workspaceId: WORKSPACE,
    agentId,
    conversationId,
    conversationKind: "channel",
    slackTeamId: "T0TURNS",
    slackChannelId: "C0TURNS",
    slackThreadTs: `${Date.now()}.${Math.floor(Math.random() * 1e6)}`,
  });
  return id;
}

/** An operator's turn on a topic of its own unless one is named. */
async function operatorTurn(topicId?: ConversationTopicId) {
  const turnId = conversationTurnIdSchema.parse(crypto.randomUUID());
  const issued = await calls.issueOperatorTurn({
    workspaceId: WORKSPACE,
    agentId,
    conversationId: conversationIdSchema.parse(conversationId),
    topicId: topicId ?? (await newTopic()),
    turnId,
    operator: "ops@api-host",
    releaseId: null,
    connectionId,
    ...LIMITS,
    ttlMs: 180_000,
  });
  if (issued.outcome !== "issued") throw new Error(issued.outcome);
  return { turnId, token: issued.token };
}

/** A turn whose root is `root`, written the way a product path would. */
async function rootedTurn(root: BudgetRoot, topicId?: ConversationTopicId) {
  const turnId = conversationTurnIdSchema.parse(crypto.randomUUID());
  const token = [
    CONVERSATION_TURN_PERMIT_TOKEN_PREFIX,
    crypto.randomUUID(),
  ].join("");
  const issued = await store.issueTurnPermitAtomic({
    turnId,
    tokenHash: hashConversationCallToken(token),
    workspaceId: WORKSPACE,
    agentId,
    conversationId: conversationIdSchema.parse(conversationId),
    topicId: topicId ?? (await newTopic()),
    requester:
      root.kind === "user"
        ? { kind: "user", id: root.userId }
        : { kind: "slack_bot", id: "B0BOT" },
    releaseId: null,
    root,
    connectionId,
    path: "/v1/messages",
    ...LIMITS,
    callKey: conversationCallKeySchema.parse(`turn-${turnId}:m2`),
    ttlMs: 180_000,
  });
  if (issued.outcome !== "issued") throw new Error(issued.outcome);
  return { turnId, token };
}

function post(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return authorize(
    new Request(`http://authorizer.invalid${path}`, {
      method: "POST",
      headers: {
        ...headers,
        "content-type": "application/json",
        authorization: `Bearer ${BEARER}`,
      },
      body: JSON.stringify(body),
    }),
  );
}

const providerAsk = (token: string, exchangeId: string) =>
  post(
    EGRESS_AUTHORIZER_PATH,
    { token, purpose: "provider" },
    { [EGRESS_EXCHANGE_ID_HEADER]: exchangeId },
  );

/** A call the proxy was granted: its exchange and the call id it reports on. */
async function granted(token: string) {
  const exchange = crypto.randomUUID();
  const response = await providerAsk(token, exchange);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { conversation_call_id: string };
  return { exchange, callId: body.conversation_call_id };
}

const usage = {
  model: MODEL,
  input_tokens: 700,
  output_tokens: 12,
  cache_creation_input_tokens: 0,
  cache_creation_1h_input_tokens: 0,
  cache_read_input_tokens: 0,
  estimated: false,
};

const report = (call: { exchange: string; callId: string }) =>
  post(EGRESS_USAGE_PATH, {
    exchange_id: call.exchange,
    conversation_call_id: call.callId,
    usage,
  });

const callsOf = (turnId: ConversationTurnId) =>
  db
    .select()
    .from(schema.conversationCalls)
    .where(eq(schema.conversationCalls.conversationTurnId, turnId))
    .orderBy(schema.conversationCalls.attempt);

const permitOf = async (turnId: ConversationTurnId) =>
  (
    await db
      .select()
      .from(schema.conversationTurnPermits)
      .where(eq(schema.conversationTurnPermits.turnId, turnId))
  )[0];

const refusals = () =>
  logs.records.filter(
    (record) => record.message === "Conversation turn call refused",
  );

describe("a conversation turn's provider calls", () => {
  test("three calls of one turn are three ledger rows of the turn, each reserved and settled on its own", async () => {
    const turn = await operatorTurn();
    const settled: string[] = [];
    for (let n = 0; n < 3; n++) {
      const call = await granted(turn.token);
      // The proxy's regrant of the same exchange is the same call.
      const again = await providerAsk(turn.token, call.exchange);
      expect(
        ((await again.json()) as { conversation_call_id: string })
          .conversation_call_id,
      ).toBe(call.callId);
      expect((await report(call)).status).toBe(200);
      settled.push(call.callId);
    }

    const rows = await callsOf(turn.turnId);
    expect(rows.map((row): string => row.id)).toEqual(settled);
    expect(new Set(settled).size).toBe(3);
    for (const [n, row] of rows.entries()) {
      expect(row).toMatchObject({
        state: "settled",
        callClass: "m2",
        conversationTurnId: turn.turnId,
        callKey: `operator-${turn.turnId}:m2`,
        attempt: n + 1,
        rootKind: "key",
        requesterUserId: null,
        model: MODEL,
        maxTokens: LIMITS.maxTokens,
        maxRequestBytes: LIMITS.maxRequestBytes,
      });
      expect(row.costUsd).toBeGreaterThan(0);
    }
    const reservations = await db
      .select()
      .from(schema.budgetReservations)
      .where(
        sql`${schema.budgetReservations.callId} IN (${sql.join(
          settled.map((id) => sql`${id}`),
          sql`, `,
        )})`,
      );
    expect(reservations.map((row) => row.state)).toEqual([
      "settled",
      "settled",
      "settled",
    ]);
    expect((await permitOf(turn.turnId))?.calls).toBe(3);
    // The turn's row is an m2 turn its operator requested.
    const [row] = await db
      .select()
      .from(schema.conversationTurns)
      .where(eq(schema.conversationTurns.id, turn.turnId));
    expect(row).toMatchObject({
      origin: "m2",
      state: "running",
      requesterKind: "operator",
      requesterId: "ops@api-host",
    });
  });

  test("a priced call answered by a model nothing prices is marked on the account's month, and the next turn's call is refused, saying why and when it lifts", async () => {
    // A cost limit and no token limit: the amount of such a call is none.
    await saveBudgetLimit(
      db as never,
      WORKSPACE,
      { kind: "team", teamId },
      { costUsd: 5, tokens: null },
    );
    authorize = createEgressAuthorizer({
      gateway: createWorkerGateway({
        work: createPostgresWorkerUnitOfWork(db),
        catalog,
        checkpoints: acceptAllCheckpoints,
        meteredCalls: conversationCallGates(store),
        options: {
          sessionBudget: { costUsd: 1_000, tokens: null },
          leaseTtlMs: 60_000,
        },
      }),
      logger: createLogger({ sinks: [logs] }),
      token: BEARER,
    });
    const turn = await operatorTurn();
    const call = await granted(turn.token);
    const answered = await post(EGRESS_USAGE_PATH, {
      exchange_id: call.exchange,
      conversation_call_id: call.callId,
      usage: { ...usage, model: "werft-test-model-nothing-prices" },
    });
    expect(answered.status).toBe(200);
    const [settled] = await callsOf(turn.turnId);
    expect(settled).toMatchObject({
      state: "settled",
      pricedBy: "unknown",
      costUsd: 0,
      tokens: 712,
    });

    const next = await operatorTurn();
    const refused = await providerAsk(next.token, crypto.randomUUID());
    expect(refused.status).toBe(403);
    const problem = (await refused.json()) as { code: string; message: string };
    expect(problem.code).toBe("BUDGET_EXCEEDED");
    expect(problem.message).toContain("no known price");
    expect(problem.message).toContain("1st of next month (UTC)");
    expect(await callsOf(next.turnId)).toEqual([]);
    expect(await permitOf(next.turnId)).toMatchObject({ refusal: "budget" });
    expect(refusals().at(-1)?.fields).toMatchObject({
      turn_id: next.turnId,
      refused_by: "unknown_price_tokens",
    });
  });

  test("a call the turn's account cannot hold is refused with nothing held, and the turn ends on that refusal", async () => {
    // Room for one call and not two.
    await saveBudgetLimit(
      db as never,
      WORKSPACE,
      { kind: "team", teamId },
      { costUsd: null, tokens: Math.floor(RESERVE.tokens * 1.5) },
    );
    const turn = await operatorTurn();
    await granted(turn.token);
    // Another turn of the agent, on a topic of its own: only the account stops it.
    const second = await operatorTurn();
    const refused = await providerAsk(second.token, crypto.randomUUID());
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { code: string }).code).toBe(
      "BUDGET_EXCEEDED",
    );
    expect(await callsOf(second.turnId)).toEqual([]);
    expect(await permitOf(second.turnId)).toMatchObject({
      refusal: "budget",
      calls: 0,
    });
    expect(refusals()).toHaveLength(1);
    expect(refusals()[0]?.fields).toMatchObject({
      turn_id: second.turnId,
      refused_by: "budget",
      budget_root_kind: "key",
    });

    expect(await calls.endTurn(second.turnId)).toEqual({
      ended: "recorded",
      state: "no_decision",
      refusal: "budget",
      limit: null,
    });
    const [row] = await db
      .select()
      .from(schema.conversationTurns)
      .where(eq(schema.conversationTurns.id, second.turnId));
    expect(row?.state).toBe("no_decision");
    expect(row?.endedAt).not.toBeNull();
  });

  test("a call that never finishes stays of unknown end and keeps its reservation", async () => {
    const turn = await operatorTurn();
    const call = await granted(turn.token);
    await db
      .update(schema.conversationCalls)
      .set({ startedAt: sql`now() - interval '1 hour'` })
      .where(eq(schema.conversationCalls.id, call.callId as never));

    expect(await store.markUnknown({ limit: 10, dryRun: false })).toEqual({
      unknown: 1,
    });
    // Nothing releases it, the reconciler's release included.
    expect(await store.releaseExpired({ limit: 10, dryRun: false })).toEqual({
      released: 0,
    });
    const [row] = await callsOf(turn.turnId);
    expect(row?.state).toBe("in_flight");
    expect(row?.unknownAt).not.toBeNull();
    const [reservation] = await db
      .select()
      .from(schema.budgetReservations)
      .where(eq(schema.budgetReservations.callId, call.callId));
    expect(reservation?.state).toBe("reserved");
    expect(reservation?.unknownAt).not.toBeNull();
    // A late report settles it at what it says.
    expect((await report(call)).status).toBe(200);
    expect((await callsOf(turn.turnId))[0]?.state).toBe("settled");
  });

  test("a turn a person asked for is charged to that person, one with no person to the agent's team", async () => {
    const userId = crypto.randomUUID();
    const person = await rootedTurn({ kind: "user", userId });
    const bot = await rootedTurn({ kind: "slack_bot" });
    const operator = await operatorTurn();
    const accountOf = async (callId: string) => {
      const [row] = await db
        .select({
          ownerKind: schema.budgetAccounts.ownerKind,
          ownerId: schema.budgetAccounts.ownerId,
        })
        .from(schema.budgetReservations)
        .innerJoin(
          schema.budgetAccounts,
          eq(schema.budgetAccounts.id, schema.budgetReservations.accountId),
        )
        .where(eq(schema.budgetReservations.callId, callId));
      return row;
    };

    const personCall = await granted(person.token);
    const botCall = await granted(bot.token);
    const operatorCall = await granted(operator.token);

    expect(await accountOf(personCall.callId)).toEqual({
      ownerKind: "user",
      ownerId: userId,
    });
    expect(await accountOf(botCall.callId)).toEqual({
      ownerKind: "team",
      ownerId: teamId,
    });
    expect(await accountOf(operatorCall.callId)).toEqual({
      ownerKind: "team",
      ownerId: teamId,
    });
    expect((await callsOf(person.turnId))[0]).toMatchObject({
      rootKind: "user",
      requesterUserId: userId,
    });
    expect((await callsOf(bot.turnId))[0]).toMatchObject({
      rootKind: "slack_bot",
      requesterUserId: null,
    });
    expect((await callsOf(operator.turnId))[0]).toMatchObject({
      rootKind: "key",
      requesterUserId: null,
    });
  });

  test("the provider route without a live permit is refused, and so is an ended turn's", async () => {
    const unknown = [
      CONVERSATION_TURN_PERMIT_TOKEN_PREFIX,
      crypto.randomUUID(),
    ].join("");
    expect((await providerAsk(unknown, crypto.randomUUID())).status).toBe(401);

    const turn = await operatorTurn();
    const call = await granted(turn.token);
    // Another call's exchange is not this turn's to take.
    const other = await operatorTurn();
    expect((await providerAsk(other.token, call.exchange)).status).toBe(401);
    expect((await report(call)).status).toBe(200);
    expect((await calls.endTurn(turn.turnId)).ended).toBe("recorded");
    expect((await providerAsk(turn.token, crypto.randomUUID())).status).toBe(
      401,
    );
    // An expired permit, its turn still running.
    const late = await operatorTurn();
    await db
      .update(schema.conversationTurnPermits)
      .set({ expiresAt: sql`now() - interval '1 second'` })
      .where(eq(schema.conversationTurnPermits.turnId, late.turnId));
    expect((await providerAsk(late.token, crypto.randomUUID())).status).toBe(
      401,
    );
    expect(await callsOf(turn.turnId)).toHaveLength(1);
    expect(await callsOf(late.turnId)).toEqual([]);
  });

  test("a decided turn's engine still makes the provider calls that close it, until its end; a voided turn or one with no decision makes none", async () => {
    const topicId = await newTopic();
    const turn = await operatorTurn(topicId);
    const leaseId = conversationTurnLeaseIdSchema.parse(crypto.randomUUID());
    const runtimeId = conversationRuntimeIdSchema.parse(crypto.randomUUID());
    await db.execute(sql`
      INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
        state, take_by, take_ms, lease_id, runtime_id, lease_expires_at)
      VALUES (${turn.turnId}::uuid, ${crypto.randomUUID()}::uuid, 1,
        ${topicId}::uuid, 'leased', now(), 0, ${leaseId}::uuid,
        ${runtimeId}::uuid, now() + interval '150 seconds')`);
    expect(
      await schema.createPostgresConversationReadToolStore(db).recordDecision({
        turnId: turn.turnId,
        leaseId,
        runtimeId,
        decision: { tool: "no_reply", reason: "nothing to add" },
      }),
    ).toEqual({ outcome: "recorded", state: "decided" });
    const closing = await granted(turn.token);
    expect((await report(closing)).status).toBe(200);
    expect(await calls.endTurn(turn.turnId)).toMatchObject({
      ended: "already_ended",
      state: "decided",
    });
    expect((await providerAsk(turn.token, crypto.randomUUID())).status).toBe(
      401,
    );
    expect(await callsOf(turn.turnId)).toHaveLength(1);
    for (const state of ["voided_by_delete", "no_decision"] as const) {
      const ended = await operatorTurn();
      await db
        .update(schema.conversationTurns)
        .set({ state, endedAt: new Date() })
        .where(eq(schema.conversationTurns.id, ended.turnId));
      expect((await providerAsk(ended.token, crypto.randomUUID())).status).toBe(
        401,
      );
      expect(await callsOf(ended.turnId)).toEqual([]);
    }
  });

  test("a model gone from the connection since the turn began: no new call on it, while the call already made carries on and settles", async () => {
    const turn = await operatorTurn();
    const call = await granted(turn.token);
    const connection = catalog.connections[connectionId];
    if (!connection) throw new Error("the test catalog has no connection");
    (catalog.connections as Record<string, typeof connection>)[connectionId] = {
      ...connection,
      models: [],
    };
    expect((await providerAsk(turn.token, crypto.randomUUID())).status).toBe(
      409,
    );
    expect((await providerAsk(turn.token, call.exchange)).status).toBe(200);
    expect((await report(call)).status).toBe(200);
    expect(await callsOf(turn.turnId)).toHaveLength(1);
  });

  test("the call limits hold at the proxy's ask: one call at a time on a topic, and a person's fifth call at once goes too", async () => {
    const topic = await newTopic();
    const first = await operatorTurn(topic);
    const beside = await operatorTurn(topic);
    await granted(first.token);
    // The turn counts once: its next call need not wait for the last to settle.
    await granted(first.token);
    const limited = await providerAsk(beside.token, crypto.randomUUID());
    expect(limited.status).toBe(403);
    expect(await limited.json()).toMatchObject({
      details: { reason_code: "conversation_call_limit_topic" },
    });
    expect(await permitOf(beside.turnId)).toMatchObject({
      refusal: "concurrency",
      calls: 0,
    });

    const userId = crypto.randomUUID();
    const turns = [];
    for (let n = 0; n < 5; n++) {
      turns.push(await rootedTurn({ kind: "user", userId }));
    }
    for (const turn of turns) await granted(turn.token);
    expect(
      refusals().map((record) => [
        record.fields?.turn_id,
        record.fields?.limit,
      ]),
    ).toEqual([[beside.turnId, "topic"]]);
    const open = await db
      .select({ id: schema.conversationCalls.id })
      .from(schema.conversationCalls)
      .where(
        and(
          eq(schema.conversationCalls.requesterUserId, userId),
          eq(schema.conversationCalls.state, "in_flight"),
        ),
      );
    expect(open).toHaveLength(5);
  });
});

describe("a conversation turn's limits, held by the server", () => {
  test("a runtime past its own count: the ninth provider call of a turn is refused at the permit with nothing held, and the turn ends on the model call limit, held by the server", async () => {
    const turn = await operatorTurn();
    for (let n = 0; n < 8; n++) {
      expect((await report(await granted(turn.token))).status).toBe(200);
    }
    const ninth = await providerAsk(turn.token, crypto.randomUUID());
    expect(ninth.status).toBe(403);
    expect(await ninth.json()).toMatchObject({
      details: { reason_code: "conversation_turn_call_limit" },
    });
    expect(await callsOf(turn.turnId)).toHaveLength(8);
    expect(await permitOf(turn.turnId)).toMatchObject({
      calls: 8,
      refusal: "turn_limit",
    });
    expect(refusals().at(-1)?.fields).toMatchObject({
      turn_id: turn.turnId,
      refused_by: "turn_limit",
    });
    // The only reservations in this database: one per granted call.
    const held = await db
      .select({ callId: schema.budgetReservations.callId })
      .from(schema.budgetReservations);
    expect(held.map((row) => row.callId).sort()).toEqual(
      (await callsOf(turn.turnId)).map((call) => call.id).sort(),
    );

    // Whatever the runtime reported, the refusal says the server held it.
    expect(
      await calls.endTurn(turn.turnId, {
        outcome: "failed",
        reason: "engine_failed",
      }),
    ).toEqual({
      ended: "recorded",
      state: "no_decision",
      refusal: "turn_limit",
      limit: { limit: "model_call_limit", by: "server" },
    });
    const [row] = await db
      .select()
      .from(schema.conversationTurns)
      .where(eq(schema.conversationTurns.id, turn.turnId));
    expect(row).toMatchObject({
      state: "no_decision",
      limitReached: "model_call_limit",
      limitReachedBy: "server",
    });
  });

  test("a permit held to its runtime's lease grants no call once the lease is out, its turn still running", async () => {
    const turn = await operatorTurn();
    await calls.boundTurnPermit(turn.turnId, new Date(Date.now() + 60_000));
    await granted(turn.token);
    // A bound that comes after its lease ended still ends the permit there.
    await calls.boundTurnPermit(turn.turnId, new Date(Date.now() - 5_000));
    expect((await providerAsk(turn.token, crypto.randomUUID())).status).toBe(
      401,
    );
    // A bound never lengthens a permit.
    await calls.boundTurnPermit(turn.turnId, new Date(Date.now() + 600_000));
    expect((await providerAsk(turn.token, crypto.randomUUID())).status).toBe(
      401,
    );
    expect(await callsOf(turn.turnId)).toHaveLength(1);

    expect(
      await calls.endTurn(turn.turnId, {
        outcome: "failed",
        reason: "lease_expired",
      }),
    ).toMatchObject({ limit: { limit: "time_limit", by: "server" } });
  });

  test("a turn the runtime cut at a limit keeps that limit, held by the runner; a turn ended otherwise keeps none", async () => {
    const cut = await operatorTurn();
    expect(
      (
        await calls.endTurn(cut.turnId, {
          outcome: "failed",
          reason: "tool_call_limit",
        })
      ).limit,
    ).toEqual({ limit: "tool_call_limit", by: "runner" });
    const failed = await operatorTurn();
    expect(
      (
        await calls.endTurn(failed.turnId, {
          outcome: "failed",
          reason: "engine_failed",
        })
      ).limit,
    ).toBeNull();
    const rows = await db
      .select({
        id: schema.conversationTurns.id,
        limitReached: schema.conversationTurns.limitReached,
        limitReachedBy: schema.conversationTurns.limitReachedBy,
      })
      .from(schema.conversationTurns);
    expect(rows).toEqual(
      expect.arrayContaining([
        {
          id: cut.turnId,
          limitReached: "tool_call_limit",
          limitReachedBy: "runner",
        },
        { id: failed.turnId, limitReached: null, limitReachedBy: null },
      ]),
    );
  });
});

describe("why a conversation turn ended, kept on its row", () => {
  const endOf = async (turnId: ConversationTurnId) =>
    (
      await db
        .select({
          state: schema.conversationTurns.state,
          reason: schema.conversationTurns.endReason,
          detail: schema.conversationTurns.endDetail,
        })
        .from(schema.conversationTurns)
        .where(eq(schema.conversationTurns.id, turnId))
    )[0];

  test("a runtime's report is kept as it came: done with no decision, or failed with the engine's word", async () => {
    const undecided = await operatorTurn();
    await calls.endTurn(undecided.turnId, {
      outcome: "completed",
      text: "an answer the model wrote but never decided",
    });
    const failed = await operatorTurn();
    await calls.endTurn(failed.turnId, {
      outcome: "failed",
      reason: "engine_failed",
      detail: "api_error",
    });
    const wordless = await operatorTurn();
    await calls.endTurn(wordless.turnId, {
      outcome: "failed",
      reason: "runtime_failed",
    });
    expect(await endOf(undecided.turnId)).toEqual({
      state: "no_decision",
      reason: "completed_no_decision",
      detail: null,
    });
    expect(await endOf(failed.turnId)).toEqual({
      state: "no_decision",
      reason: "engine_failed",
      detail: "api_error",
    });
    expect(await endOf(wordless.turnId)).toEqual({
      state: "no_decision",
      reason: "runtime_failed",
      detail: null,
    });
  });

  test("the queue's own end is kept: no runtime took it, its lease ran out, it went stale; a turn never queued says so", async () => {
    const ends = [
      ["not_taken", { outcome: "failed", reason: "not_taken" }],
      ["lease_expired", { outcome: "failed", reason: "lease_expired" }],
      ["stale", { outcome: "failed", reason: "stale" }],
      ["not_queued", undefined],
    ] as const;
    for (const [reason, outcome] of ends) {
      const turn = await operatorTurn();
      await calls.endTurn(turn.turnId, outcome);
      expect({ reason, end: await endOf(turn.turnId) }).toEqual({
        reason,
        end: { state: "no_decision", reason, detail: null },
      });
    }
  });

  test("a call the account refused is why, whatever the runtime then reported, and no engine word goes with it", async () => {
    await saveBudgetLimit(
      db as never,
      WORKSPACE,
      { kind: "team", teamId },
      { costUsd: null, tokens: Math.floor(RESERVE.tokens * 1.5) },
    );
    await granted((await operatorTurn()).token);
    const refused = await operatorTurn();
    expect((await providerAsk(refused.token, crypto.randomUUID())).status).toBe(
      403,
    );
    expect(
      await calls.endTurn(refused.turnId, {
        outcome: "failed",
        reason: "engine_failed",
        detail: "api_error",
      }),
    ).toMatchObject({ ended: "recorded", refusal: "budget" });
    expect(await endOf(refused.turnId)).toEqual({
      state: "no_decision",
      reason: "budget",
      detail: null,
    });
  });

  test("a call refused a place on its topic is why", async () => {
    const topic = await newTopic();
    const first = await operatorTurn(topic);
    const beside = await operatorTurn(topic);
    await granted(first.token);
    expect((await providerAsk(beside.token, crypto.randomUUID())).status).toBe(
      403,
    );
    await calls.endTurn(beside.turnId, {
      outcome: "completed",
      text: "",
    });
    expect(await endOf(beside.turnId)).toEqual({
      state: "no_decision",
      reason: "concurrency",
      detail: null,
    });
  });

  test("a turn ended already keeps the reason it ended with: a later report writes none over it", async () => {
    const turn = await operatorTurn();
    await calls.endTurn(turn.turnId, {
      outcome: "failed",
      reason: "lease_expired",
    });
    expect(
      (
        await calls.endTurn(turn.turnId, {
          outcome: "failed",
          reason: "engine_failed",
          detail: "overloaded_error",
        })
      ).ended,
    ).toBe("already_ended");
    expect(await endOf(turn.turnId)).toEqual({
      state: "no_decision",
      reason: "lease_expired",
      detail: null,
    });
  });

  test("the table keeps a reason to a turn that ended with no decision, and an engine word to one with a reason, in its shape", async () => {
    const running = await operatorTurn();
    const write = async (set: string) =>
      client
        .query(`UPDATE conversation_turns SET ${set} WHERE id = $1`, [
          running.turnId,
        ])
        .then(
          () => "written",
          (error: Error) => error.message,
        );
    for (const set of [
      // A running turn has no end yet.
      "end_reason = 'engine_failed'",
      "state = 'no_decision', ended_at = now(), end_reason = 'not_a_reason'",
      "state = 'no_decision', ended_at = now(), end_detail = 'api_error'",
      "state = 'no_decision', ended_at = now(), end_reason = 'engine_failed', end_detail = 'Has spaces in it'",
    ]) {
      expect(await write(set)).toContain("conversation_turns_end_reason_check");
    }
    expect(
      await write(
        "state = 'no_decision', ended_at = now(), end_reason = 'engine_failed', end_detail = 'api_error'",
      ),
    ).toBe("written");
  });
});
