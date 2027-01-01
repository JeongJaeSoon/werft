import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { createPostgresWorkerUnitOfWork } from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { testBox } from "@werft-ai/db/testing/web-address-key";
import { createLogger } from "@werft-ai/observability";
import {
  type ConnectionDiscovery,
  connectionKeyRefused,
  createWorkerGateway,
  hashJudgmentToken,
} from "@werft-ai/platform";
import { acceptAllCheckpoints } from "@werft-ai/platform/testing/checkpoints";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createEgressAuthorizer,
  EGRESS_EXCHANGES_PATH,
  EGRESS_USAGE_PATH,
} from "../api/egress/egress-authorizer.ts";
import {
  EGRESS_PROVIDER_ERROR_TYPE_HEADER,
  EGRESS_PROVIDER_STATUS_HEADER,
} from "../api/egress/headers.ts";
import { EGRESS_MODEL_CALLS_PATH } from "../api/egress/model-calls.ts";
import { testCatalog } from "../testing/catalog.ts";
import { claimed } from "../testing/claims.ts";
import { TEST_OWNER } from "../testing/releases.ts";
import { wireEgressLedgers } from "./egress-ledgers.ts";

// The ledgers as the API server hands them to its egress authorizer, asked
// with the bodies the egress proxy sends (credential.test.ts pins them).

const bearer = crypto.randomUUID();
const reserve = {
  model: "gpt-6-luna",
  input_tokens: 40_000,
  output_tokens: 1_000,
  cache_creation_input_tokens: 0,
  cache_creation_1h_input_tokens: 0,
  cache_read_input_tokens: 0,
  estimated: true,
};

const PROVIDER = {
  kind: "anthropic" as const,
  endpoint: "https://api.anthropic.invalid",
  auth: {
    kind: "api_key" as const,
    value: "catalog-provider-key",
    ref: { stored: "connection:test-connection" },
  },
};
/** What the provider answers when asked which models it serves. */
let providerAnswers: number;
let providerAsked: number;
/** Until it reads the settings again this server holds a key replaced since. */
let settingsRead: boolean;
const discovery: ConnectionDiscovery = {
  connection: () => ({ provider: PROVIDER, models: [] }),
  caughtUp: async () => {
    settingsRead = true;
  },
  urlProblem: () => null,
  http: async () => {
    providerAsked += 1;
    return {
      status: settingsRead ? providerAnswers : 401,
      headers: new Headers(),
      text: '{"data":[],"has_more":false}',
    };
  },
};

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: ReturnType<typeof createWorkerGateway>;
let authorize: (request: Request) => Promise<Response>;
/** What the proxies said they gave up of the records of a call's end. */
let dropped: number[];

beforeEach(async () => {
  dropped = [];
  providerAnswers = 200;
  providerAsked = 0;
  settingsRead = false;
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = createWorkerGateway({
    work: createPostgresWorkerUnitOfWork(db),
    catalog: testCatalog({
      provider: PROVIDER,
      repositories: {
        "sample-app": {
          url: "https://git.invalid/agent/app.git",
          branch: "main",
          auth: { kind: "github_app", registered: true },
        },
      },
    }),
    checkpoints: acceptAllCheckpoints,
    settingsCaughtUp: async () => {},
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 60_000,
    },
  });
  const logger = createLogger({ sinks: [] });
  authorize = createEgressAuthorizer({
    gateway,
    logger,
    ...wireEgressLedgers((id) => connectionKeyRefused(discovery, id), {
      db,
      secretKey: testBox,
      logger,
      sessionBudget: async () => ({ costUsd: 25, tokens: null }),
      counters: {
        modelCallRecordsDropped: { add: (count) => dropped.push(count) },
      },
    }),
    token: bearer,
  });
});

afterEach(async () => {
  setSystemTime();
  await client.close();
});

function open(
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
  path = EGRESS_EXCHANGES_PATH,
) {
  return authorize(
    new Request(`http://authorizer.invalid${path}`, {
      method: "POST",
      headers: {
        ...headers,
        "content-type": "application/json",
        authorization: `Bearer ${bearer}`,
      },
      body: JSON.stringify({ op: "open", ...body }),
    }),
  );
}

/** The connections and models refused; "" stands for every model. */
const refusals = async () =>
  (await db.select().from(schema.providerRefusals)).map((it) => [
    it.connectionId,
    it.model,
  ]);

describe("the egress ledgers the API server wires", () => {
  test("a judgment's open reaches the judgment ledger and makes its row, and its 401 stands for the connection it was opened on", async () => {
    const claim = await claimed(db, gateway);
    const workspaceId = crypto.randomUUID();
    await db.insert(schema.workspaces).values({
      id: workspaceId,
      slug: `judge-${workspaceId.slice(0, 8)}`,
      name: "judge",
    });
    await db
      .update(schema.sessions)
      .set({ workspaceId })
      .where(eq(schema.sessions.id, claim.session_id));
    const judgmentId = crypto.randomUUID();
    await db.insert(schema.achievementJudgments).values({
      id: judgmentId,
      workspaceId,
      ownerId: TEST_OWNER,
      sessionId: claim.session_id,
      trigger: "evidence",
      status: "running",
      nextAttemptAt: new Date(),
      leaseToken: crypto.randomUUID(),
      leaseExpiresAt: new Date(Date.now() + 60_000),
      tokenHash: hashJudgmentToken(crypto.randomUUID()),
    });
    const judgeOn = (connectionId: string) =>
      db
        .update(schema.workspaces)
        .set({
          settings: { achievement_judge: { connection_id: connectionId } },
        })
        .where(eq(schema.workspaces.id, workspaceId));
    await judgeOn("judge");
    const exchangeId = crypto.randomUUID();
    const response = await open({
      exchange_id: exchangeId,
      judgment_id: judgmentId,
      reserve,
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ state: "open" });
    expect(
      await db
        .select({
          exchangeId: schema.achievementJudgmentExchanges.exchangeId,
          judgmentId: schema.achievementJudgmentExchanges.judgmentId,
        })
        .from(schema.achievementJudgmentExchanges),
    ).toEqual([{ exchangeId, judgmentId }]);

    // The provider refused it: kept, without the provider asked of its key,
    // for the connection it went on, not the one chosen while it ran.
    await judgeOn("judge-next");
    const released = await open(
      {
        op: "release",
        exchange_id: exchangeId,
        judgment_id: judgmentId,
        reserve,
      },
      { [EGRESS_PROVIDER_STATUS_HEADER]: "401" },
    );
    expect(released.ok).toBe(true);
    expect(await refusals()).toEqual([["judge", ""]]);
    expect(providerAsked).toBe(0);
  });

  /** A session's calls the provider refused, one exchange each. */
  async function sessionRefused(status: string, times = 1) {
    const claim = await claimed(db, gateway);
    for (let time = 0; time < times; time += 1) {
      const call = {
        exchange_id: crypto.randomUUID(),
        session_id: claim.session_id,
        attempt_id: claim.attempt_id,
        reserve: { ...reserve, model: "claude-opus-5" },
      };
      await open(call);
      await open(
        { op: "release", ...call },
        {
          [EGRESS_PROVIDER_STATUS_HEADER]: status,
          [EGRESS_PROVIDER_ERROR_TYPE_HEADER]: "permission_error",
        },
      );
    }
    // The authorizer answers a release before it looks into the refusal.
    await Bun.sleep(100);
    return claim;
  }

  test("a session's 401s have the connection's provider asked of its key as stored now once in ten minutes, and are kept only when it refuses the key itself", async () => {
    await sessionRefused("401", 3);
    expect(providerAsked).toBe(1);
    expect(await refusals()).toEqual([]);

    setSystemTime(Date.now() + 10 * 60_000);
    await sessionRefused("401");
    expect(providerAsked).toBe(2);
  });

  test("a session's 401 on a key the provider refuses stands for the connection until a session's call is answered", async () => {
    providerAnswers = 401;
    const claim = await sessionRefused("401");
    const [session] = await db
      .select({ spec: schema.sessions.runtimeSpec })
      .from(schema.sessions);
    expect(await refusals()).toEqual([
      [(session?.spec as { connection: { id: string } }).connection.id, ""],
    ]);

    const call = {
      exchange_id: crypto.randomUUID(),
      session_id: claim.session_id,
      attempt_id: claim.attempt_id,
    };
    const counted = { ...reserve, model: "claude-opus-5" };
    await open({ ...call, reserve: counted });
    const reported = await open(
      { op: undefined, ...call, usage: { ...counted, estimated: false } },
      {},
      EGRESS_USAGE_PATH,
    );
    expect(reported.ok).toBe(true);
    expect(await refusals()).toEqual([]);
  });

  test("a session's 403 says nothing: no provider is asked and nothing is kept", async () => {
    providerAnswers = 401;
    await sessionRefused("403");
    expect(providerAsked).toBe(0);
    expect(await refusals()).toEqual([]);
  });

  test("a session's open reaches the provider exchanges, not anything the provider line hands over", async () => {
    const claim = await claimed(db, gateway);
    const exchangeId = crypto.randomUUID();
    const response = await open({
      exchange_id: exchangeId,
      session_id: claim.session_id,
      attempt_id: claim.attempt_id,
      reserve: { ...reserve, model: "claude-opus-5" },
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ state: "open" });
    expect(
      await db
        .select({
          exchangeId: schema.providerExchanges.exchangeId,
          sessionId: schema.providerExchanges.sessionId,
        })
        .from(schema.providerExchanges),
    ).toEqual([{ exchangeId, sessionId: claim.session_id }]);
  });

  test("how an opened call ended is kept beside its money, and the count dropped is handed on", async () => {
    const claim = await claimed(db, gateway);
    const call = {
      exchange_id: crypto.randomUUID(),
      session_id: claim.session_id,
      attempt_id: claim.attempt_id,
    };
    await open({ ...call, reserve: { ...reserve, model: "claude-opus-5" } });
    const told = await open(
      {
        op: undefined,
        ...call,
        model: "claude-opus-5",
        ended_as: "broken",
        http_status: 200,
        stream_error: "api_error",
        provider_request_id: "req_1",
        provider_message_id: "msg_1",
        tokens: {
          input_tokens: 1,
          output_tokens: 2,
          cache_creation_input_tokens: 3,
          cache_read_input_tokens: 4,
        },
        first_header_ms: 40,
        duration_ms: 40,
        ended_ago_ms: 0,
        dropped: 3,
      },
      {},
      EGRESS_MODEL_CALLS_PATH,
    );
    expect(told.status).toBe(200);
    expect(await db.select().from(schema.modelCalls)).toMatchObject([
      {
        exchangeId: call.exchange_id,
        attemptId: claim.attempt_id,
        endedAs: "broken",
        httpStatus: 200,
        streamError: "api_error",
        providerRequestId: "req_1",
        providerMessageId: "msg_1",
        inputTokens: 1,
        outputTokens: 2,
        cacheCreationInputTokens: 3,
        cacheReadInputTokens: 4,
      },
    ]);
    expect(dropped).toEqual([3]);
  });
});
