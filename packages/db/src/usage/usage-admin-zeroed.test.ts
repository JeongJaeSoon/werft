import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationId,
  conversationCallKeySchema,
  conversationIdSchema,
  conversationTurnIdSchema,
  parseSessionId,
  scopesForRole,
  sessionUsageResponseSchema,
  usageSummaryQuerySchema,
  usageSummaryResponseSchema,
} from "@werft-ai/contracts";
import {
  callerFor,
  chargeSettledUsage,
  createAuthorizationPolicy,
  createConversationCalls,
  createUsageService,
  hashConversationCallToken,
  PRICE_VERSION,
  type ProviderUsage,
  type SessionCatalog,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationCalls } from "../conversations/conversation-call-store.ts";
import { recordOpenedSession } from "../conversations/index.ts";
import {
  createPostgresWorkerUnitOfWork,
  createProviderExchangeLedger,
} from "../index.ts";
import { saveBudgetLimit } from "../limits/budget-accounts.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  attempts,
  conversationCalls,
  conversations,
  memberTeams,
  providerConnections,
  sessions,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { createPostgresUsageReader } from "./usage-reader.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  // Sessions, attempts and calls stand alone here: no foreign keys or
  // triggers.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const WORKSPACE = randomUUID();
const RELAY = "http://litellm:4000";
// Neither price table nor the LiteLLM snapshot names it.
const UNLISTED = "werft-test-model-nothing-prices";

// Call U: a million input and a hundred thousand output tokens.
const callU = (model: string): ProviderUsage => ({
  model,
  inputTokens: 1_000_000,
  outputTokens: 100_000,
  cacheCreationInputTokens: 0,
  cacheCreation1hInputTokens: 0,
  cacheReadInputTokens: 0,
  speed: "standard",
  inferenceGeo: "global",
  webSearchRequests: 0,
  webFetchRequests: 0,
  codeExecutionRequests: 0,
  estimated: false,
});

const NONE = { call_count: 0, token_count: 0, models: [] };
const ONE_SONNET_CALL = {
  call_count: 1,
  token_count: 1_100_000,
  models: [{ model: "claude-sonnet-5", call_count: 1, token_count: 1_100_000 }],
};

// A session accepted on a connection row as the settings store keeps it:
// `billing: none` (an old connection the operator set to nothing) marks it
// unmetered; a relay inside the operator's network declares no billing.
async function session(connection: {
  network: "private" | null;
  billing?: "none";
}) {
  const sessionId = randomUUID();
  const attemptId = `att-${randomUUID()}`;
  const connectionId = `conn-${randomUUID()}`;
  await db.insert(providerConnections).values({
    id: connectionId,
    definition: {
      kind: "litellm",
      endpoint: RELAY,
      auth: { kind: "api_key", stored: `connection:${connectionId}` },
      ...(connection.billing === undefined
        ? {}
        : { billing: connection.billing }),
    },
    credentialSource: "stored",
    origin: "console",
    network: connection.network,
  });
  const digest = createHash("sha256").update(connectionId).digest("hex");
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: WORKSPACE,
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
    repositoryId: "app",
    checkpointRevision: 1,
    runtimeSpec: { connection: { id: connectionId } },
    specSource: {},
    specSourceDigest: digest,
    specDigest: digest,
    unmetered: connection.billing === "none",
  });
  await db.insert(attempts).values({
    id: attemptId,
    sessionId,
    executionId: `exec-${attemptId}`,
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 1,
    state: "running",
    leaseExpiresAt: new Date("2030-01-01T00:00:00Z"),
  });
  return { sessionId, attemptId };
}

// Reported and priced as the gateway prices it.
async function reported(
  who: { sessionId: string; attemptId: string },
  usage: ProviderUsage,
) {
  const result = await createPostgresWorkerUnitOfWork(
    db,
  ).recordProviderUsageAtomic({
    exchangeId: randomUUID(),
    ...who,
    usage,
    priceFor: (call) => chargeSettledUsage(usage, call),
    priceVersion: PRICE_VERSION,
  });
  if (result.outcome !== "recorded") throw new Error(result.outcome);
  return result;
}

const service = () =>
  createUsageService({
    authorization: createAuthorizationPolicy(),
    reader: createPostgresUsageReader(db),
    limits: {
      executionSeats: { seats: 0, basis: "configured" },
      queuedInputLimitPerSession: 3,
      storageLimitBytes: Number.MAX_SAFE_INTEGER,
      maxTurnSeconds: 60,
      sessionCostLimitUsd: 25,
      sessionTokenLimit: null,
      providerMaxRetries: 0,
    },
  });

const admin = () =>
  callerFor(
    {
      kind: "user",
      id: randomUUID(),
      workspace_id: WORKSPACE,
      role: "admin",
      scopes: [...scopesForRole("admin")],
    },
    { kind: "web" },
    randomUUID(),
  );

async function sessionFigures(sessionId: string) {
  return sessionUsageResponseSchema.parse(
    await service().getSessionUsage(testCaller(WORKSPACE), sessionId),
  ).admin_zeroed;
}

async function summaryFigures() {
  return usageSummaryResponseSchema.parse(
    await service().getUsageSummary(
      admin(),
      usageSummaryQuerySchema.parse({
        scope: "installation",
        since: "2026-01-01",
      }),
    ),
  ).admin_zeroed;
}

describe("usage gives the tokens of the calls the operator set to nothing apart (T7)", () => {
  test("a call on a connection set to nothing (billing: none) counts under its model, for the session and the summary", async () => {
    const who = await session({ network: "private", billing: "none" });
    expect(await reported(who, callU("claude-sonnet-5"))).toMatchObject({
      costUsd: 0,
      pricedBy: "unmetered",
    });
    expect(await sessionFigures(who.sessionId)).toEqual(ONE_SONNET_CALL);
    expect(await summaryFigures()).toEqual(ONE_SONNET_CALL);
  });

  test("a call answered under another name counts under the model its request named", async () => {
    const who = await session({ network: "private", billing: "none" });
    const exchangeId = randomUUID();
    expect(
      await createProviderExchangeLedger(db, {
        admits: async () => () => true,
      }).open({ exchangeId, ...who, reserve: callU("claude-sonnet-5") }),
    ).toMatchObject({ outcome: "created" });
    const answered = callU("sonnet-internal-build7");
    expect(
      await createPostgresWorkerUnitOfWork(db).recordProviderUsageAtomic({
        exchangeId,
        ...who,
        usage: answered,
        priceFor: (call) => chargeSettledUsage(answered, call),
        priceVersion: PRICE_VERSION,
      }),
    ).toMatchObject({ outcome: "recorded", pricedBy: "unmetered" });
    expect(await sessionFigures(who.sessionId)).toEqual(ONE_SONNET_CALL);
  });

  test("a call of a model nothing prices inside the operator's network costs nothing but is not counted", async () => {
    const who = await session({ network: "private" });
    expect(await reported(who, callU(UNLISTED))).toMatchObject({
      costUsd: 0,
      pricedBy: "unmetered",
    });
    expect(await sessionFigures(who.sessionId)).toEqual(NONE);
    expect(await summaryFigures()).toEqual(NONE);
  });

  test("a conversation call on a connection set to nothing counts in the summary and for the session its turn opened; one of a model nothing prices does not", async () => {
    const catalog = {
      connections: {
        "conn-local": {
          provider: {
            kind: "litellm",
            endpoint: RELAY,
            billing: "none",
            auth: { kind: "api_key", value: "k", ref: { stored: "c" } },
          },
          models: ["claude-sonnet-5"],
        },
        "conn-relay": {
          provider: {
            kind: "litellm",
            endpoint: RELAY,
            auth: { kind: "api_key", value: "k", ref: { stored: "c" } },
          },
          models: [UNLISTED],
          network: "private",
        },
      },
    } as unknown as Pick<SessionCatalog, "connections">;
    const teamId = randomUUID();
    const agentId = randomUUID();
    const userId = randomUUID();
    await db.insert(memberTeams).values({
      id: teamId,
      workspaceId: WORKSPACE,
      name: `team-${teamId.slice(0, 8)}`,
    });
    await fixtureAgent(db, {
      id: agentId,
      workspaceId: WORKSPACE,
      managingTeamId: teamId,
      slug: `a-${agentId.slice(0, 8)}`,
      name: "agent",
    });
    const conversationId: ConversationId = conversationIdSchema.parse(
      randomUUID(),
    );
    await db.insert(conversations).values({
      id: conversationId,
      workspaceId: WORKSPACE,
      agentId,
      kind: "channel",
      teamId: "T0ZEROED",
      channelId: `C${agentId.slice(0, 8)}`,
    });
    await saveBudgetLimit(
      db,
      WORKSPACE,
      { kind: "user", userId },
      { costUsd: 1, tokens: null },
    );
    // The relay's stored row, which a settlement reads its network from.
    await db.insert(providerConnections).values({
      id: "conn-relay",
      definition: {
        kind: "litellm",
        endpoint: RELAY,
        auth: { kind: "api_key", stored: "connection:conn-relay" },
      },
      credentialSource: "stored",
      origin: "console",
      network: "private",
    });
    const store = createPostgresConversationCalls(db);
    const called = async (connectionId: string, usage: ProviderUsage) => {
      const issued = await createConversationCalls({ store, catalog }).issue({
        workspaceId: WORKSPACE,
        agentId,
        conversationId,
        topicId: null,
        callClass: "m2",
        releaseId: null,
        callKey: conversationCallKeySchema.parse(`${randomUUID()}:m2`),
        attempt: 1,
        root: { kind: "user", userId },
        connectionId,
        model: usage.model,
        maxTokens: 256,
        maxRequestBytes: 4_096,
      });
      if (issued.outcome !== "issued") throw new Error(issued.outcome);
      const exchangeId = randomUUID();
      const granted = await store.authorizeAtomic({
        tokenHash: hashConversationCallToken(issued.token),
        exchangeId,
      });
      if (granted.outcome !== "ok") throw new Error(granted.outcome);
      return store.settleAtomic({
        callId: granted.callId,
        exchangeId,
        usage,
        priceFor: (row) => chargeSettledUsage(usage, row),
      });
    };
    for (const [connectionId, model] of [
      ["conn-local", "claude-sonnet-5"],
      ["conn-relay", UNLISTED],
    ] as const) {
      expect(await called(connectionId, callU(model))).toMatchObject({
        outcome: "settled",
        costUsd: 0,
        pricedBy: "unmetered",
      });
    }
    expect(await summaryFigures()).toEqual(ONE_SONNET_CALL);
    // Both calls are of the turn that opened a session with no call of its
    // own: only the one set to nothing is the session's.
    const opened = await session({ network: null });
    const turnId = conversationTurnIdSchema.parse(randomUUID());
    await db
      .update(conversationCalls)
      .set({ conversationTurnId: turnId })
      .where(eq(conversationCalls.conversationId, conversationId));
    await recordOpenedSession(db, turnId, parseSessionId(opened.sessionId));
    expect(await sessionFigures(opened.sessionId)).toEqual(ONE_SONNET_CALL);
  });
});
