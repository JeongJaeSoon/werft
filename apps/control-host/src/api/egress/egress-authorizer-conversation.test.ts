import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationCallId,
  conversationCallKeySchema,
  conversationIdSchema,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createPostgresConversationCalls,
  createPostgresWorkerUnitOfWork,
  createProviderLine,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { createLogger } from "@werft-ai/observability";
import {
  conversationCallGates,
  createConversationCalls,
  createWorkerGateway,
} from "@werft-ai/platform";
import { acceptAllCheckpoints } from "@werft-ai/platform/testing/checkpoints";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { errorOf } from "../../testing/api-error.ts";
import { testCatalog } from "../../testing/catalog.ts";
import {
  createEgressAuthorizer,
  EGRESS_ASK_AGAIN_HEADER,
  EGRESS_AUTHORIZER_PATH,
  EGRESS_EXCHANGE_ID_HEADER,
  EGRESS_FEATURES_HEADER,
  EGRESS_LINE_CALLER_WAITS,
  EGRESS_LINE_CALLER_WAITS_HEADER,
  EGRESS_PROVIDER_LINE_HEADER,
  EGRESS_USAGE_PATH,
} from "./egress-authorizer.ts";

// Built here so no literal reads as a credential.
const BEARER = crypto.randomUUID();
const WORKSPACE = "00000000-0000-4000-8000-0000000000c3";
const MODEL = "claude-haiku-4-5";

let client: PGlite;
let db: PgliteDatabase<typeof tables>;
let authorize: (request: Request) => Promise<Response>;
let calls: ReturnType<typeof createConversationCalls>;
let issue: ReturnType<typeof createConversationCalls>["issue"];
let agentId: string;
let conversationId: string;
let connectionId: string;
// Every keep of a provider's 429 the authorizer started.
let keeping: Promise<unknown>[];

beforeEach(async () => {
  keeping = [];
  client = await migratedPGlite();
  // The agent and its team alone; their other rows are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema: tables });
  const catalog = testCatalog({
    provider: {
      kind: "anthropic",
      endpoint: "https://api.anthropic.invalid",
      auth: {
        kind: "api_key",
        value: "catalog-provider-key",
        ref: { stored: "connection:test-connection" },
      },
    },
    models: [MODEL],
    repositories: {},
  });
  connectionId = Object.keys(catalog.connections)[0] ?? "";
  const store = createPostgresConversationCalls(db as never);
  const gateway = createWorkerGateway({
    work: createPostgresWorkerUnitOfWork(db),
    catalog,
    checkpoints: acceptAllCheckpoints,
    meteredCalls: conversationCallGates(store),
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 60_000,
    },
  });
  calls = createConversationCalls({ store, catalog });
  authorize = createEgressAuthorizer({
    gateway,
    logger: createLogger({ sinks: [] }),
    askProviderLine: createProviderLine(db as never).askProviderLine,
    recordThrottle: (throttle) => {
      const kept = schema.recordProviderThrottle(db, throttle);
      keeping.push(kept);
      return kept;
    },
    token: BEARER,
  });
  issue = calls.issue;
  const teamId = crypto.randomUUID();
  agentId = crypto.randomUUID();
  await db.insert(schema.memberTeams).values({
    id: teamId,
    workspaceId: WORKSPACE,
    name: "team",
  });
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
    teamId: "T0CALLS",
    channelId: "C0CALLS",
  });
});

afterEach(async () => {
  await client.close();
});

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

async function issued(
  callClass: "m1" | "summary" = "m1",
  topicId: string | null = null,
) {
  const callKey = conversationCallKeySchema.parse(
    `${crypto.randomUUID()}:${callClass}`,
  );
  const result = await issue({
    workspaceId: WORKSPACE,
    agentId,
    conversationId: conversationIdSchema.parse(conversationId),
    topicId: topicId as never,
    callClass,
    releaseId: null,
    callKey,
    attempt: 1,
    root: { kind: "user", userId: crypto.randomUUID() },
    connectionId,
    model: MODEL,
    maxTokens: 128,
    maxRequestBytes: 2_048,
  });
  if (result.outcome !== "issued") throw new Error(result.outcome);
  return { ...result, callKey };
}

const providerAsk = (token: string, exchangeId?: string) =>
  post(
    EGRESS_AUTHORIZER_PATH,
    { token, purpose: "provider" },
    exchangeId === undefined ? {} : { [EGRESS_EXCHANGE_ID_HEADER]: exchangeId },
  );

/**
 * A Messages call's grant question from a proxy that asks the line, and
 * says its caller waits unless `callerWaits` is false (a proxy from before).
 */
const lineAsk = (token: string, exchangeId: string, callerWaits = true) =>
  post(
    EGRESS_AUTHORIZER_PATH,
    { token, purpose: "provider" },
    {
      [EGRESS_EXCHANGE_ID_HEADER]: exchangeId,
      [EGRESS_PROVIDER_LINE_HEADER]: "1",
      ...(callerWaits
        ? {
            [EGRESS_FEATURES_HEADER]: `registered-upstream,${EGRESS_LINE_CALLER_WAITS}`,
          }
        : {}),
    },
  );

/** The provider answered a call on the connection and model 429. */
async function heldBack() {
  const other = await issued();
  await schema.recordProviderThrottle(db as never, {
    call: { conversationCallId: other.callId },
    model: MODEL,
    retryAfterSeconds: 30,
  });
  await calls.giveUp(other.callId);
}

/** A thread of the conversation's channel. */
async function topic() {
  const id = crypto.randomUUID();
  await db.insert(schema.conversationTopics).values({
    id,
    workspaceId: WORKSPACE,
    agentId,
    conversationId,
    conversationKind: "channel",
    slackTeamId: "T0CALLS",
    slackChannelId: "C0CALLS",
    slackThreadTs: "1700000000.000100",
  });
  return id;
}

const stateOf = async (callId: ConversationCallId) =>
  (
    await db
      .select({ state: schema.conversationCalls.state })
      .from(schema.conversationCalls)
      .where(eq(schema.conversationCalls.id, callId))
  )[0]?.state;

const line = () =>
  db
    .select({
      key: schema.providerCallLine.lineKey,
      grade: schema.providerCallLine.grade,
    })
    .from(schema.providerCallLine);

const usage = {
  model: MODEL,
  input_tokens: 700,
  output_tokens: 12,
  cache_creation_input_tokens: 0,
  cache_creation_1h_input_tokens: 0,
  cache_read_input_tokens: 0,
  estimated: false,
};

test("a conversation call's token is granted for its exchange, once, and its use settles the call", async () => {
  const call = await issued();
  const exchange = crypto.randomUUID();
  const granted = await providerAsk(call.token, exchange);
  expect(granted.status).toBe(200);
  expect(await granted.json()).toEqual({
    conversation_call_id: call.callId,
    upstream: {
      url: "https://api.anthropic.invalid",
      headers: [["x-api-key", "catalog-provider-key"]],
    },
    request_limits: {
      path: "/v1/messages",
      model: MODEL,
      max_tokens: 128,
      max_request_bytes: 2_048,
    },
  });
  // The proxy's regrant of the same exchange; another exchange is refused.
  expect((await providerAsk(call.token, exchange)).status).toBe(200);
  expect((await providerAsk(call.token, crypto.randomUUID())).status).toBe(401);

  const reported = await post(EGRESS_USAGE_PATH, {
    exchange_id: exchange,
    conversation_call_id: call.callId,
    usage,
  });
  expect(reported.status).toBe(200);
  const answer = (await reported.json()) as {
    cost_usd: number;
    priced_by: string;
  };
  expect(answer.cost_usd).toBeGreaterThan(0);
  const [row] = await db
    .select()
    .from(schema.conversationCalls)
    .where(eq(schema.conversationCalls.id, call.callId));
  expect(row?.state).toBe("settled");
  expect(row?.costUsd).toBe(answer.cost_usd);
  // The same report again is answered the same; from another exchange, 409.
  const again = await post(EGRESS_USAGE_PATH, {
    exchange_id: exchange,
    conversation_call_id: call.callId,
    usage,
  });
  expect(await again.json()).toEqual(answer);
  const other = await post(EGRESS_USAGE_PATH, {
    exchange_id: crypto.randomUUID(),
    conversation_call_id: call.callId,
    usage,
  });
  expect(other.status).toBe(409);
});

test("a proxy that names no exchange gets no grant for a conversation call", async () => {
  const call = await issued();
  expect((await providerAsk(call.token)).status).toBe(401);
  expect((await providerAsk(call.token, "not-a-uuid")).status).toBe(401);
  const [row] = await db
    .select()
    .from(schema.conversationCalls)
    .where(eq(schema.conversationCalls.id, call.callId));
  expect(row?.state).toBe("reserved");
});

test("a conversation call's report after a provider's 429 keeps it on the call's connection and model, and is answered as one without it", async () => {
  const reportOf = async (headers: Record<string, string>) => {
    const call = await issued();
    const exchange = crypto.randomUUID();
    expect((await providerAsk(call.token, exchange)).status).toBe(200);
    const reported = await post(
      EGRESS_USAGE_PATH,
      {
        exchange_id: exchange,
        conversation_call_id: call.callId,
        usage: { ...usage, input_tokens: 0, output_tokens: 0 },
      },
      headers,
    );
    return { status: reported.status, answer: await reported.json() };
  };
  const plain = await reportOf({});
  const limited = await reportOf({
    "x-werft-provider-status": "429",
    "x-werft-provider-retry-after": "30",
  });
  expect(limited).toEqual(plain);
  await Promise.all(keeping);
  expect(keeping).toHaveLength(1);
  const rows = await db
    .select({
      connectionId: schema.providerThrottles.connectionId,
      model: schema.providerThrottles.model,
      count: schema.providerThrottles.throttledCount,
    })
    .from(schema.providerThrottles);
  expect(rows).toEqual([{ connectionId, model: MODEL, count: 1 }]);
});

test("a usage report for no such call is 404", async () => {
  const reported = await post(EGRESS_USAGE_PATH, {
    exchange_id: crypto.randomUUID(),
    conversation_call_id: crypto.randomUUID(),
    usage,
  });
  expect(reported.status).toBe(404);
});

test("a judgment call and a summary call wait in the second grade before their tokens are bound, and the wait says their caller waits", async () => {
  await heldBack();
  for (const callClass of ["m1", "summary"] as const) {
    const call = await issued(callClass);
    const waiting = await lineAsk(call.token, crypto.randomUUID());
    expect(waiting.status).toBe(503);
    expect(waiting.headers.get(EGRESS_LINE_CALLER_WAITS_HEADER)).toBe("1");
    expect(waiting.headers.get(EGRESS_ASK_AGAIN_HEADER)).not.toBeNull();
    expect(await errorOf(waiting)).toMatchObject({
      retryable: true,
      details: { reason_code: "provider_line_second" },
    });
    expect(await stateOf(call.callId)).toBe("reserved");
    expect(await line()).toContainEqual({
      key: `call:${call.callKey}`,
      grade: "second",
    });
  }
});

test("a judgment call the line lets go is granted with no grade on its grant, since its token cannot be asked again", async () => {
  await heldBack();
  const call = await issued();
  const exchange = crypto.randomUUID();
  expect((await lineAsk(call.token, exchange)).status).toBe(503);
  await db.update(schema.providerThrottles).set({
    throttledUntil: sql`clock_timestamp() - interval '1 minute'`,
    lastOutAt: sql`clock_timestamp() - interval '1 minute'`,
    probeOutAt: sql`clock_timestamp() - interval '1 minute'`,
  });
  const granted = await lineAsk(call.token, exchange);
  expect(granted.status).toBe(200);
  const grant = (await granted.json()) as Record<string, unknown>;
  expect(grant.conversation_call_id).toBe(call.callId);
  expect(grant).not.toHaveProperty("provider_line");
  expect(await stateOf(call.callId)).toBe("in_flight");
});

test("a proxy that does not say its caller waits is answered for a judgment call as before: no line, a grant while the provider holds calls back", async () => {
  await heldBack();
  const call = await issued();
  const granted = await lineAsk(call.token, crypto.randomUUID(), false);
  expect(granted.status).toBe(200);
  expect(await granted.json()).not.toHaveProperty("provider_line");
  expect(await line()).toEqual([]);
});

test("a judgment call told to wait holds its topic only until its caller gives it up: a call of the topic then goes", async () => {
  await heldBack();
  const topicId = await topic();
  const judgment = await issued("m1", topicId);
  expect((await lineAsk(judgment.token, crypto.randomUUID())).status).toBe(503);
  // Reserved, it still holds the topic's one call place, which a person's
  // turn of the topic waits for (topicCallInProgress).
  await expect(issued("summary", topicId)).rejects.toThrow(
    "concurrency_limited",
  );
  // The executor gives up a call the proxy answered with an error.
  expect((await calls.giveUp(judgment.callId)).outcome).toBe("released");
  expect((await issued("summary", topicId)).outcome).toBe("issued");
});
