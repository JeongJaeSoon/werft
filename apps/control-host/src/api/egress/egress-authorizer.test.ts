import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { BudgetAccountId } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createJudgmentExchangeLedger,
  createPostgresJudgmentEgress,
  createPostgresWorkerUnitOfWork,
  createProviderExchangeLedger,
  recordEgressAccess,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { createLogger, type LogRecord } from "@werft-ai/observability";
import {
  admitsReservations,
  createWorkerGateway,
  hashJudgmentToken,
  InstallationConfigUnavailableError,
  type ProviderExchangeDeps,
  type ProviderExchangeInput,
  type ProviderExchangeLedger,
  providerExchangesOf,
  type SessionBudget,
  WorkerGatewayError,
} from "@werft-ai/platform";
import { acceptAllCheckpoints } from "@werft-ai/platform/testing/checkpoints";
import { createObjectRouteSigner } from "@werft-ai/storage";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { errorOf } from "../../testing/api-error.ts";
import { testCatalog } from "../../testing/catalog.ts";
import { claimed } from "../../testing/claims.ts";
import { authorizerError } from "../../testing/listener-refusal.ts";
import { TEST_OWNER } from "../../testing/releases.ts";
import { createApiApp } from "../app.ts";
import { hostPortOf } from "../oidc/provider-http.ts";
import { registerWorkerRoutes } from "../routes/workers/worker.ts";
import {
  createEgressAuthorizer,
  EGRESS_AUTHORIZER_PATH,
  EGRESS_BUDGET_WAIT_HEADER,
  EGRESS_EXCHANGE_CALL_HEADER,
  EGRESS_EXCHANGES_PATH,
  EGRESS_FEATURES_HEADER,
  EGRESS_PRIVATE_DENY_PATH,
  EGRESS_USAGE_PATH,
  egressAuthorizerConfigFromEnv,
  throttleSecondsOf,
} from "./egress-authorizer.ts";

const AUTHORIZER_TOKEN = "authorizer-token-for-tests-0123456789";

let client: PGlite;
let db: PgliteDatabase<typeof tables>;
let gateway: ReturnType<typeof createWorkerGateway>;
let authorize: (request: Request) => Promise<Response>;
let settingsCaughtUp: () => Promise<void>;
let recordAccess: typeof recordEgressAccess;

beforeEach(async () => {
  settingsCaughtUp = async () => {};
  recordAccess = recordEgressAccess;
  client = await migratedPGlite();
  db = drizzle(client, { schema: tables });
  gateway = createWorkerGateway({
    work: createPostgresWorkerUnitOfWork(db),
    catalog: testCatalog({
      provider: {
        kind: "anthropic",
        endpoint: "https://api.anthropic.invalid",
        auth: {
          kind: "api_key",
          value: "catalog-provider-key",
          ref: { stored: "connection:test-connection" },
        },
      },
      repositories: {
        "sample-app": {
          url: "https://git.invalid/agent/app.git",
          branch: "main",
          auth: { kind: "github_app", registered: true },
        },
      },
    }),
    checkpoints: acceptAllCheckpoints,
    settingsCaughtUp: () => settingsCaughtUp(),
    recordEgressAccess: (access) => recordAccess(db, access),
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 60_000,
    },
  });
  authorize = createEgressAuthorizer({
    gateway,
    logger: createLogger({ sinks: [] }),
    token: AUTHORIZER_TOKEN,
  });
});

afterEach(async () => {
  await client.close();
});

function ask(
  body: unknown,
  options: {
    bearer?: string | null;
    path?: string;
    method?: string;
    headers?: Record<string, string>;
  } = {},
) {
  const bearer =
    options.bearer === undefined ? AUTHORIZER_TOKEN : options.bearer;
  return authorize(
    new Request(
      `http://authorizer.invalid${options.path ?? EGRESS_AUTHORIZER_PATH}`,
      {
        method: options.method ?? "POST",
        headers: {
          "content-type": "application/json",
          ...(bearer === null ? {} : { authorization: `Bearer ${bearer}` }),
          ...options.headers,
        },
        body: typeof body === "string" ? body : JSON.stringify(body),
      },
    ),
  );
}

describe("egress authorizer", () => {
  test("a settings read that fails is 503 retryable on the provider route, never a grant on the last read", async () => {
    const claim = await claimed(db, gateway);
    settingsCaughtUp = async () => {
      throw Object.assign(new Error("terminating connection"), {
        code: "57P01",
      });
    };
    const provider = await ask({
      token: claim.runtime_config.provider.auth.token,
      purpose: "provider",
    });
    expect(provider.status).toBe(503);
    expect(await errorOf(provider)).toMatchObject({
      code: "BACKEND_UNAVAILABLE",
      retryable: true,
    });
  });

  test("turns a live token into its upstream and the credential to inject", async () => {
    const claim = await claimed(db, gateway);
    const provider = await ask({
      token: claim.runtime_config.provider.auth.token,
      purpose: "provider",
    });
    expect(provider.status).toBe(200);
    expect(await provider.json()).toEqual({
      session_id: claim.session_id,
      attempt_id: claim.attempt_id,
      upstream: {
        url: "https://api.anthropic.invalid",
        headers: [["x-api-key", "catalog-provider-key"]],
      },
    });
  });

  test("a packages token opens a public registry with no credential, and nothing else", async () => {
    const claim = await claimed(db, gateway);
    const packages = claim.packages?.access.token ?? "";
    expect(packages.startsWith("wek_")).toBe(true);
    const npm = await ask({
      token: packages,
      purpose: "packages",
      registry: "npm",
    });
    expect(npm.status).toBe(200);
    expect(await npm.json()).toEqual({
      session_id: claim.session_id,
      attempt_id: claim.attempt_id,
      upstream: { url: "https://registry.npmjs.org", headers: [] },
      counted: { route: "packages", route_ref: "npm" },
    });
    const gosum = await ask({
      token: packages,
      purpose: "packages",
      registry: "gosum",
    });
    expect((await gosum.json()).upstream.url).toBe("https://sum.golang.org");
    // A registry the route never names, and a token for another route.
    expect(
      (await ask({ token: packages, purpose: "packages", registry: "cargo" }))
        .status,
    ).toBe(400);
    expect(
      (
        await ask({
          token: claim.object_store.access.token,
          purpose: "packages",
          registry: "npm",
        })
      ).status,
    ).toBe(401);
    expect((await ask({ token: packages, purpose: "provider" })).status).toBe(
      401,
    );
  });

  test("answers nothing without its own bearer, whatever the token", async () => {
    const claim = await claimed(db, gateway);
    const body = {
      token: claim.runtime_config.provider.auth.token,
      purpose: "provider",
    };
    for (const bearer of [null, "wrong", `${AUTHORIZER_TOKEN}x`, ""]) {
      const response = await ask(body, { bearer });
      expect(response.status).toBe(401);
      expect(await response.text()).not.toContain("catalog-provider-key");
    }
    // The worker's own session credential is not the authorizer's bearer.
    expect((await ask(body, { bearer: claim.session_credential })).status).toBe(
      401,
    );
  });

  test("refuses anything but one small, well-formed request", async () => {
    const claim = await claimed(db, gateway);
    const token = claim.runtime_config.provider.auth.token;
    expect(
      (await ask({ token, purpose: "provider" }, { path: "/" })).status,
    ).toBe(404);
    expect(
      (await ask({ token, purpose: "provider" }, { method: "PUT" })).status,
    ).toBe(404);
    for (const body of [
      "not json",
      { token },
      { token, purpose: "gateway" },
      { token, purpose: "provider", extra: true },
      { token: "", purpose: "provider" },
    ]) {
      expect((await ask(body)).status).toBe(400);
    }
    expect(
      (await ask({ token: "x".repeat(20 * 1024), purpose: "provider" })).status,
    ).toBe(413);
  });

  test("a chunked body is refused at 16 KiB, before the rest is read", async () => {
    let pulled = 0;
    const response = await authorize(
      new Request(`http://authorizer.invalid${EGRESS_AUTHORIZER_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${AUTHORIZER_TOKEN}`,
        },
        // 17 KiB, then a body that never ends.
        body: new ReadableStream<Uint8Array>({
          pull(controller) {
            pulled += 1;
            if (pulled <= 17) controller.enqueue(new Uint8Array(1024));
            else return new Promise(() => {});
          },
        }),
      }),
    );
    expect(response.status).toBe(413);
    expect(pulled).toBeLessThanOrEqual(18);
  });

  test("an unknown token is 401, and a token for the other route too", async () => {
    const claim = await claimed(db, gateway);
    expect(
      (await ask({ token: "wep_unknown", purpose: "provider" })).status,
    ).toBe(401);
    expect(
      (
        await ask({
          token: claim.runtime_config.provider.auth.token,
          purpose: "repository",
        })
      ).status,
    ).toBe(401);
  });

  test("is not a route on the API's own listener, which workers can reach", async () => {
    const claim = await claimed(db, gateway);
    const app = createApiApp({
      registerInternalRoutes: (router) => registerWorkerRoutes(router, gateway),
    });
    for (const path of [
      EGRESS_AUTHORIZER_PATH,
      `/internal${EGRESS_AUTHORIZER_PATH}`,
      `/internal/worker${EGRESS_AUTHORIZER_PATH}`,
    ]) {
      const response = await app.request(path, {
        method: "POST",
        headers: {
          authorization: `Bearer ${AUTHORIZER_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          token: claim.runtime_config.provider.auth.token,
          purpose: "provider",
        }),
      });
      expect(response.status).not.toBe(200);
      expect(await response.text()).not.toContain("catalog-provider-key");
    }
  });
});

describe("usage reports", () => {
  const counts = {
    input_tokens: 0,
    output_tokens: 1_000,
    cache_creation_input_tokens: 0,
    cache_creation_1h_input_tokens: 0,
    cache_read_input_tokens: 0,
    estimated: false,
  };

  async function report(usage: Record<string, unknown>) {
    const claim = await claimed(db, gateway);
    const exchangeId = crypto.randomUUID();
    const response = await ask(
      {
        exchange_id: exchangeId,
        session_id: claim.session_id,
        attempt_id: claim.attempt_id,
        usage: { model: "claude-opus-5", ...counts, ...usage },
      },
      { path: EGRESS_USAGE_PATH },
    );
    const [row] = await db
      .select({
        speed: schema.providerUsage.speed,
        inferenceGeo: schema.providerUsage.inferenceGeo,
        webSearchRequests: schema.providerUsage.webSearchRequests,
        webFetchRequests: schema.providerUsage.webFetchRequests,
        codeExecutionRequests: schema.providerUsage.codeExecutionRequests,
        pricedBy: schema.providerUsage.pricedBy,
      })
      .from(schema.providerUsage)
      .where(eq(schema.providerUsage.exchangeId, exchangeId));
    const [session] = await db
      .select({ costUsd: schema.sessions.costUsd })
      .from(schema.sessions)
      .where(eq(schema.sessions.id, claim.session_id));
    return {
      status: response.status,
      body: await response.json(),
      row,
      sessionCost: session?.costUsd,
    };
  }

  test("a fast call's searches are charged on top of its fast rate, and the ledger row keeps both", async () => {
    // claude-opus-5 fast: $50 out per million; two searches at $0.01.
    expect(
      await report({
        speed: "fast",
        inference_geo: "global",
        web_search_requests: 2,
        web_fetch_requests: 4,
        code_execution_requests: 1,
      }),
    ).toEqual({
      status: 200,
      body: { cost_usd: 0.07, priced_by: "table" },
      row: {
        speed: "fast",
        inferenceGeo: "global",
        webSearchRequests: 2,
        webFetchRequests: 4,
        codeExecutionRequests: 1,
        pricedBy: "table",
      },
      sessionCost: 0.07,
    });
  });

  test("a US-only call pays 1.1x and the ledger row says so", async () => {
    // claude-opus-5: $25 out per million.
    const { body, row } = await report({
      speed: "standard",
      inference_geo: "us",
    });
    expect(body).toEqual({ cost_usd: 0.0275, priced_by: "table" });
    expect(row).toMatchObject({ inferenceGeo: "us", pricedBy: "table" });
  });

  test("a report from a proxy that does not send the speed or the geo is priced high", async () => {
    const { status, body, row } = await report({});
    expect(status).toBe(200);
    // claude-opus-5's $25 out at the highest speed (6x) and geo (1.1x)
    // multiples either table has.
    expect(body).toEqual({ cost_usd: 0.165, priced_by: "table" });
    expect(row).toMatchObject({
      speed: "unknown",
      inferenceGeo: "unknown",
      webSearchRequests: 0,
      pricedBy: "table",
    });
  });

  test("a row from before the migration still matches its old proxy's retry", async () => {
    const claim = await claimed(db, gateway);
    const exchangeId = crypto.randomUUID();
    // Written as wrote it: no speed, no tool counts.
    await db.insert(schema.providerUsage).values({
      exchangeId,
      sessionId: claim.session_id,
      attemptId: claim.attempt_id,
      model: "claude-opus-5",
      inputTokens: 0,
      outputTokens: 1_000,
      cacheCreationInputTokens: 0,
      cacheCreation1hInputTokens: 0,
      cacheReadInputTokens: 0,
      estimated: false,
      costUsd: 0.025,
      pricedBy: "table",
    });
    const retry = await ask(
      {
        exchange_id: exchangeId,
        session_id: claim.session_id,
        attempt_id: claim.attempt_id,
        usage: { model: "claude-opus-5", ...counts },
      },
      { path: EGRESS_USAGE_PATH },
    );
    expect(retry.status).toBe(200);
    // A replay prices nothing: the answer is what was charged.
    expect(await retry.json()).toEqual({ cost_usd: 0.025, priced_by: "table" });
  });

  test("a report from a proxy that still sends its answer's time counts, and the time is not kept", async () => {
    const claim = await claimed(db, gateway);
    const exchangeId = crypto.randomUUID();
    const response = await ask(
      {
        exchange_id: exchangeId,
        session_id: claim.session_id,
        attempt_id: claim.attempt_id,
        usage: { model: "claude-opus-5", ...counts },
      },
      {
        path: EGRESS_USAGE_PATH,
        headers: { "x-werft-first-header-ms": "1234" },
      },
    );
    expect(response.status).toBe(200);
    const rows = await db
      .select({ exchangeId: schema.providerUsage.exchangeId })
      .from(schema.providerUsage)
      .where(eq(schema.providerUsage.exchangeId, exchangeId));
    expect(rows).toEqual([{ exchangeId }]);
  });
});

describe("the provider exchange ledger route", () => {
  const reserve = {
    model: "claude-opus-5",
    input_tokens: 900,
    output_tokens: 4_096,
    cache_creation_input_tokens: 0,
    cache_creation_1h_input_tokens: 0,
    cache_read_input_tokens: 0,
    estimated: true,
  };
  const used = { ...reserve, output_tokens: 40, estimated: false };
  let records: LogRecord[];
  let withLedger: (request: Request) => Promise<Response>;
  // Room for a few of these reserves; a test narrows it to none.
  let budget: SessionBudget;

  // What the authorizer asked to keep of a provider's 429, and how.
  let throttles: Parameters<typeof schema.recordProviderThrottle>[1][];
  let keeping: Promise<unknown>[];
  let keepThrottle: (
    throttle: Parameters<typeof schema.recordProviderThrottle>[1],
  ) => Promise<unknown>;

  beforeEach(() => {
    budget = { costUsd: 25, tokens: null };
    records = [];
    throttles = [];
    keeping = [];
    keepThrottle = (throttle) => schema.recordProviderThrottle(db, throttle);
    const logger = createLogger({
      sinks: [{ write: (record) => void records.push(record) }],
    });
    withLedger = createEgressAuthorizer({
      gateway,
      logger,
      exchanges: providerExchangesOf({
        ledger: createProviderExchangeLedger(db, {
          admits: async () => admitsReservations(budget),
        }),
        logger,
      }),
      recordThrottle: (throttle) => {
        throttles.push(throttle);
        const kept = keepThrottle(throttle);
        keeping.push(kept.catch(() => {}));
        return kept;
      },
      token: AUTHORIZER_TOKEN,
    });
  });

  function send(
    body: unknown,
    options: { bearer?: string | null; headers?: Record<string, string> } = {},
  ) {
    const bearer =
      options.bearer === undefined ? AUTHORIZER_TOKEN : options.bearer;
    return withLedger(
      new Request(`http://authorizer.invalid${EGRESS_EXCHANGES_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(bearer === null ? {} : { authorization: `Bearer ${bearer}` }),
          ...options.headers,
        },
        body: JSON.stringify(body),
      }),
    );
  }

  async function ledgerRows() {
    return db.select().from(schema.providerExchanges);
  }

  async function spendOf(sessionId: string) {
    const [session] = await db
      .select({
        costUsd: schema.sessions.costUsd,
        providerTokens: schema.sessions.providerTokens,
      })
      .from(schema.sessions)
      .where(eq(schema.sessions.id, sessionId));
    return session;
  }

  test("an API without the ledger answers the route 404, as an older one does", async () => {
    const response = await ask(
      { op: "renew", exchange_id: crypto.randomUUID() },
      { path: EGRESS_EXCHANGES_PATH },
    );
    expect(response.status).toBe(404);
  });

  test("the proxy's bearer is required and a malformed body is refused", async () => {
    const renew = { op: "renew", exchange_id: crypto.randomUUID() };
    expect((await send(renew, { bearer: null })).status).toBe(401);
    expect((await send(renew, { bearer: "x".repeat(40) })).status).toBe(401);
    expect((await send({ op: "close", exchange_id: "x" })).status).toBe(400);
    expect(
      (await send({ ...renew, session_id: crypto.randomUUID() })).status,
    ).toBe(400);
  });

  test("a cut takes the proxy's bearer as a release does, then settles the call at once as estimated", async () => {
    const claim = await claimed(db, gateway);
    const call = {
      exchange_id: crypto.randomUUID(),
      session_id: claim.session_id,
      attempt_id: claim.attempt_id,
      reserve,
    };
    expect((await send({ op: "open", ...call })).status).toBe(201);
    const cut = { op: "cut", ...call };
    expect((await send(cut, { bearer: null })).status).toBe(401);
    expect((await send(cut, { bearer: "x".repeat(40) })).status).toBe(401);
    expect(await ledgerRows()).toHaveLength(1);
    expect((await spendOf(claim.session_id))?.costUsd).toBe(0);

    const settled = await send(cut);
    expect(settled.status).toBe(200);
    expect(await settled.json()).toEqual({ state: "estimated" });
    expect(await ledgerRows()).toEqual([]);
    const [usage] = await db
      .select({
        inputTokens: schema.providerUsage.inputTokens,
        outputTokens: schema.providerUsage.outputTokens,
        estimated: schema.providerUsage.estimated,
        costUsd: schema.providerUsage.costUsd,
      })
      .from(schema.providerUsage)
      .where(eq(schema.providerUsage.exchangeId, call.exchange_id));
    expect(usage).toMatchObject({
      inputTokens: 225,
      outputTokens: 0,
      estimated: true,
    });
    expect((await spendOf(claim.session_id))?.costUsd).toBe(usage?.costUsd);
    const cutLine = records.find(
      (record) =>
        record.message ===
        "Provider exchange cut before its answer settled as estimated",
    );
    expect(cutLine).toMatchObject({
      session_id: claim.session_id,
      attempt_id: claim.attempt_id,
      exchange_id: call.exchange_id,
    });
    expect(cutLine?.fields).toEqual({ cost_usd: usage?.costUsd });
    // Again, as a retried cut: settled once.
    const again = await send(cut);
    expect(await again.json()).toEqual({ state: "settled" });
    expect((await spendOf(claim.session_id))?.costUsd).toBe(usage?.costUsd);
  });

  test("an open makes a row once; repeating it extends it; renewing answers what is there", async () => {
    const claim = await claimed(db, gateway);
    const open = {
      op: "open",
      exchange_id: crypto.randomUUID(),
      session_id: claim.session_id,
      attempt_id: claim.attempt_id,
      reserve,
    };
    const created = await send(open);
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ state: "open" });
    const again = await send(open);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ state: "open" });
    const [row] = await ledgerRows();
    expect(row).toMatchObject({
      exchangeId: open.exchange_id,
      sessionId: claim.session_id,
      attemptId: claim.attempt_id,
      reserve: {
        model: "claude-opus-5",
        inputTokens: 900,
        outputTokens: 4_096,
        speed: "unknown",
        inferenceGeo: "unknown",
        estimated: true,
      },
    });

    const renewed = await send({ op: "renew", exchange_id: open.exchange_id });
    expect(await renewed.json()).toEqual({ state: "open" });
    const gone = await send({ op: "renew", exchange_id: crypto.randomUUID() });
    expect(gone.status).toBe(200);
    expect(await gone.json()).toEqual({ state: "gone" });
  });

  test("an open for no such attempt is 404 and one under another owner's id is 409", async () => {
    const claim = await claimed(db, gateway);
    const exchangeId = crypto.randomUUID();
    const missing = await send({
      op: "open",
      exchange_id: exchangeId,
      session_id: claim.session_id,
      attempt_id: "att-missing",
      reserve,
    });
    expect(missing.status).toBe(404);
    await send({
      op: "open",
      exchange_id: exchangeId,
      session_id: claim.session_id,
      attempt_id: claim.attempt_id,
      reserve,
    });
    const other = await claimed(db, gateway);
    const conflict = await send({
      op: "open",
      exchange_id: exchangeId,
      session_id: other.session_id,
      attempt_id: other.attempt_id,
      reserve,
    });
    expect(conflict.status).toBe(409);
    expect(await ledgerRows()).toHaveLength(1);
  });

  test("a release of another owner's exchange id is 409 and the row stays the opener's", async () => {
    const opener = await claimed(db, gateway);
    const exchangeId = crypto.randomUUID();
    await send({
      op: "open",
      exchange_id: exchangeId,
      session_id: opener.session_id,
      attempt_id: opener.attempt_id,
      reserve,
    });
    const other = await claimed(db, gateway);
    const conflict = await send({
      op: "release",
      exchange_id: exchangeId,
      session_id: other.session_id,
      attempt_id: other.attempt_id,
      reserve,
    });
    expect(conflict.status).toBe(409);
    const rows = await ledgerRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      exchangeId,
      sessionId: opener.session_id,
    });
  });

  test("a usage report deletes the row; a late open then answers settled and makes none", async () => {
    const claim = await claimed(db, gateway);
    const open = {
      op: "open",
      exchange_id: crypto.randomUUID(),
      session_id: claim.session_id,
      attempt_id: claim.attempt_id,
      reserve,
    };
    await send(open);
    const reported = await withLedger(
      new Request(`http://authorizer.invalid${EGRESS_USAGE_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${AUTHORIZER_TOKEN}`,
        },
        body: JSON.stringify({
          exchange_id: open.exchange_id,
          session_id: claim.session_id,
          attempt_id: claim.attempt_id,
          usage: used,
        }),
      }),
    );
    expect(reported.status).toBe(200);
    expect(await ledgerRows()).toEqual([]);
    const late = await send(open);
    expect(late.status).toBe(200);
    expect(await late.json()).toEqual({ state: "settled" });
    expect(await ledgerRows()).toEqual([]);
  });

  test("a report from another owner leaves the row and logs a warning", async () => {
    const opener = await claimed(db, gateway);
    const reporter = await claimed(db, gateway);
    const exchangeId = crypto.randomUUID();
    await send({
      op: "open",
      exchange_id: exchangeId,
      session_id: opener.session_id,
      attempt_id: opener.attempt_id,
      reserve,
    });
    const reported = await withLedger(
      new Request(`http://authorizer.invalid${EGRESS_USAGE_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${AUTHORIZER_TOKEN}`,
        },
        body: JSON.stringify({
          exchange_id: exchangeId,
          session_id: reporter.session_id,
          attempt_id: reporter.attempt_id,
          usage: used,
        }),
      }),
    );
    expect(reported.status).toBe(200);
    expect(await ledgerRows()).toHaveLength(1);
    expect(
      records.filter(
        (record) =>
          record.message === "Provider exchange ledger row names another owner",
      ),
    ).toEqual([
      expect.objectContaining({
        level: "warn",
        session_id: reporter.session_id,
        attempt_id: reporter.attempt_id,
        exchange_id: exchangeId,
      }),
    ]);
  });

  test("an open the session's budget cannot hold answers 403 BUDGET_EXCEEDED and makes no row", async () => {
    const claim = await claimed(db, gateway);
    budget.costUsd = 0.000_001;
    const refused = await send({
      op: "open",
      exchange_id: crypto.randomUUID(),
      session_id: claim.session_id,
      attempt_id: claim.attempt_id,
      reserve,
    });
    expect(refused.status).toBe(403);
    expect(await errorOf(refused)).toEqual(
      authorizerError({
        code: "BUDGET_EXCEEDED",
        message:
          "The session's spend with this call's reserve reaches its cost or token limit",
        // The proxy's log names the refuser by it.
        details: { reason_code: "session_limit" },
      }),
    );
    expect(await ledgerRows()).toEqual([]);
  });

  test("an open for a model nothing prices answers 403 BUDGET_EXCEEDED, however far under the session's limits; a priced model's does not", async () => {
    const claim = await claimed(db, gateway);
    const open = (model: string) =>
      send({
        op: "open",
        exchange_id: crypto.randomUUID(),
        session_id: claim.session_id,
        attempt_id: claim.attempt_id,
        reserve: { ...reserve, model },
      });
    const refused = await open("no-table-and-no-snapshot-names-this");
    expect(refused.status).toBe(403);
    expect(await errorOf(refused)).toMatchObject({
      code: "BUDGET_EXCEEDED",
      message:
        "The call's model has no known price, or an earlier call of this session had a cost that could not be counted: a session on a connection that bills calls no model then",
    });
    expect(await ledgerRows()).toEqual([]);
    expect((await open("claude-opus-5")).status).toBe(201);
    // A session on a connection declared free calls it as before.
    await db
      .update(schema.sessions)
      .set({ unmetered: true })
      .where(eq(schema.sessions.id, claim.session_id));
    expect((await open("no-table-and-no-snapshot-names-this")).status).toBe(
      201,
    );
  });

  test("a report has no amount when nothing prices the model its open reserved for, whatever model the answer names", async () => {
    const claim = await claimed(db, gateway);
    const call = {
      exchange_id: crypto.randomUUID(),
      session_id: claim.session_id,
      attempt_id: claim.attempt_id,
    };
    expect((await send({ op: "open", ...call, reserve })).status).toBe(201);
    // As an older API opened it, under its allowance for such tokens.
    await db
      .update(schema.providerExchanges)
      .set({
        reserve: sql`jsonb_set(reserve, '{model}', '"no-table-and-no-snapshot-names-this"')`,
        pricedBy: "unknown",
      })
      .where(eq(schema.providerExchanges.exchangeId, call.exchange_id));
    // The proxy's report carries the answer's model alone, as before.
    const reported = await withLedger(
      new Request(`http://authorizer.invalid${EGRESS_USAGE_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${AUTHORIZER_TOKEN}`,
        },
        body: JSON.stringify({ ...call, usage: used }),
      }),
    );
    expect(reported.status).toBe(200);
    // The wire keeps its number: 0 beside `unknown` is no amount.
    expect(await reported.json()).toEqual({
      cost_usd: 0,
      priced_by: "unknown",
    });
    const [row] = await db
      .select({
        model: schema.providerUsage.model,
        requestModel: schema.providerUsage.requestModel,
        costUsd: schema.providerUsage.costUsd,
        pricedBy: schema.providerUsage.pricedBy,
        priceUnknown: schema.providerUsage.priceUnknown,
      })
      .from(schema.providerUsage)
      .where(eq(schema.providerUsage.exchangeId, call.exchange_id));
    expect(row).toEqual({
      model: "claude-opus-5",
      requestModel: "no-table-and-no-snapshot-names-this",
      costUsd: 0,
      pricedBy: "unknown",
      priceUnknown: true,
    });
    expect(await spendOf(claim.session_id)).toEqual({
      costUsd: 0,
      providerTokens: 940,
    });
    expect(
      records.filter(
        (record) => record.message === "Provider usage has no known price",
      ),
    ).toHaveLength(1);
  });

  test("a call opened for a priced model and answered by one nothing prices settles with no amount and holds nothing after", async () => {
    const claim = await claimed(db, gateway);
    const call = {
      exchange_id: crypto.randomUUID(),
      session_id: claim.session_id,
      attempt_id: claim.attempt_id,
    };
    // The reserve holds claude-opus-5's amount while the call is open.
    expect((await send({ op: "open", ...call, reserve })).status).toBe(201);
    const reported = await withLedger(
      new Request(`http://authorizer.invalid${EGRESS_USAGE_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${AUTHORIZER_TOKEN}`,
        },
        body: JSON.stringify({
          ...call,
          usage: { ...used, model: "no-table-and-no-snapshot-names-this" },
        }),
      }),
    );
    expect(reported.status).toBe(200);
    expect(await reported.json()).toEqual({
      cost_usd: 0,
      priced_by: "unknown",
    });
    // The reserve is gone and nothing took its place in the session's cost.
    expect(await ledgerRows()).toEqual([]);
    expect(await spendOf(claim.session_id)).toEqual({
      costUsd: 0,
      providerTokens: 940,
    });
    const [row] = await db
      .select({
        requestModel: schema.providerUsage.requestModel,
        costUsd: schema.providerUsage.costUsd,
        priceUnknown: schema.providerUsage.priceUnknown,
      })
      .from(schema.providerUsage)
      .where(eq(schema.providerUsage.exchangeId, call.exchange_id));
    expect(row).toEqual({
      requestModel: "claude-opus-5",
      costUsd: 0,
      priceUnknown: true,
    });
  });

  test("a model nothing prices is refused for its price, whether or not the session's spend reached its cost limit", async () => {
    const claim = await claimed(db, gateway);
    const open = () =>
      send({
        op: "open",
        exchange_id: crypto.randomUUID(),
        session_id: claim.session_id,
        attempt_id: claim.attempt_id,
        reserve: { ...reserve, model: "no-table-and-no-snapshot-names-this" },
      });
    budget.costUsd = 5;
    const spent = (costUsd: number) =>
      db
        .update(schema.sessions)
        .set({ costUsd })
        .where(eq(schema.sessions.id, claim.session_id));
    for (const costUsd of [5, 4.99]) {
      await spent(costUsd);
      const refused = await open();
      expect(refused.status).toBe(403);
      expect(await errorOf(refused)).toEqual(
        authorizerError({
          code: "BUDGET_EXCEEDED",
          message:
            "The call's model has no known price, or an earlier call of this session had a cost that could not be counted: a session on a connection that bills calls no model then",
          details: { reason_code: "session_limit" },
        }),
      );
    }
    expect(await ledgerRows()).toEqual([]);
  });

  test("a release marks the call and its late open answers released; one for no such attempt is 404", async () => {
    const claim = await claimed(db, gateway);
    const call = {
      exchange_id: crypto.randomUUID(),
      session_id: claim.session_id,
      attempt_id: claim.attempt_id,
      reserve,
    };
    const released = await send({ op: "release", ...call });
    expect(released.status).toBe(200);
    expect(await released.json()).toEqual({ state: "released" });
    const late = await send({ op: "open", ...call });
    expect(late.status).toBe(200);
    expect(await late.json()).toEqual({ state: "released" });

    const missing = await send({
      op: "release",
      ...call,
      exchange_id: crypto.randomUUID(),
      attempt_id: "att-missing",
    });
    expect(missing.status).toBe(404);
  });

  describe("a provider's 429 beside a release", () => {
    const limited = (retryAfter: string) => ({
      "x-werft-provider-status": "429",
      "x-werft-provider-retry-after": retryAfter,
    });

    async function throttleRows() {
      return db
        .select({
          connectionId: schema.providerThrottles.connectionId,
          model: schema.providerThrottles.model,
          count: schema.providerThrottles.throttledCount,
          // Whole seconds from the last 429 to the end of its wait.
          waitSeconds: sql<number>`round(extract(epoch FROM ${schema.providerThrottles.throttledUntil} - ${schema.providerThrottles.lastThrottledAt}))::int`,
        })
        .from(schema.providerThrottles);
    }

    async function connectionOf(sessionId: string) {
      const [row] = await db
        .select({
          id: sql<string>`${schema.sessions.runtimeSpec} -> 'connection' ->> 'id'`,
        })
        .from(schema.sessions)
        .where(eq(schema.sessions.id, sessionId));
      if (row === undefined) throw new Error("no such session");
      return row.id;
    }

    async function callOf() {
      const claim = await claimed(db, gateway);
      return {
        claim,
        call: (exchangeId = crypto.randomUUID()) => ({
          exchange_id: exchangeId,
          session_id: claim.session_id,
          attempt_id: claim.attempt_id,
          reserve,
        }),
      };
    }

    test("is kept on the session's connection and the call's model, and the release is answered as one without it", async () => {
      const { claim, call } = await callOf();
      const plain = await send({ op: "release", ...call() });
      const with429 = await send(
        { op: "release", ...call() },
        { headers: limited("7") },
      );
      expect(with429.status).toBe(plain.status);
      expect(await with429.json()).toEqual(await plain.json());
      await Promise.all(keeping);
      const connectionId = await connectionOf(claim.session_id);
      expect(connectionId).toBeString();
      expect(await throttleRows()).toEqual([
        { connectionId, model: reserve.model, count: 1, waitSeconds: 7 },
      ]);
      // The ledger marks both releases alike.
      const rows = await ledgerRows();
      expect(rows.map((row) => row.releasedAt !== null)).toEqual([true, true]);
    });

    test("a later 429 adds to the count and never brings the end of the wait earlier", async () => {
      const { call } = await callOf();
      await send({ op: "release", ...call() }, { headers: limited("60") });
      await Promise.all(keeping);
      await send({ op: "release", ...call() }, { headers: limited("5") });
      await Promise.all(keeping);
      const [row] = await throttleRows();
      expect(row?.count).toBe(2);
      expect(row?.waitSeconds).toBeGreaterThanOrEqual(55);
    });

    test("keeps nothing for an answer that is a failure: another 5xx, or a 503 that neither says when to come back nor names the overload or a rate limit", async () => {
      const { call } = await callOf();
      for (const headers of [
        {},
        {
          "x-werft-provider-status": "500",
          "x-werft-provider-retry-after": "7",
        },
        { "x-werft-provider-status": "503" },
        {
          "x-werft-provider-status": "503",
          "x-werft-provider-error-type": "api_error",
        },
        {
          "x-werft-provider-status": "502",
          "x-werft-provider-error-type": "overloaded_error",
        },
      ]) {
        const released = await send({ op: "release", ...call() }, { headers });
        expect(released.status).toBe(200);
      }
      expect(throttles).toEqual([]);
      expect(await throttleRows()).toEqual([]);
    });

    test("a 429 that names no wait in whole seconds, a 529 and a busy 503 are kept as long as askAgainAfter waits: the first in a row 10 s, the next doubled", async () => {
      const { claim, call } = await callOf();
      await send(
        { op: "release", ...call() },
        {
          headers: {
            "x-werft-provider-status": "529",
            "x-werft-provider-asked-again": "2",
          },
        },
      );
      await Promise.all(keeping);
      const connectionId = await connectionOf(claim.session_id);
      expect(await throttleRows()).toEqual([
        { connectionId, model: reserve.model, count: 1, waitSeconds: 20 },
      ]);
      for (const headers of [
        { "x-werft-provider-status": "429" },
        limited("Wed, 21 Oct 2026 07:28:00 GMT"),
        {
          "x-werft-provider-status": "503",
          "x-werft-provider-error-type": "overloaded_error",
        },
      ]) {
        await send({ op: "release", ...call() }, { headers });
      }
      await Promise.all(keeping);
      expect(throttles.map((throttle) => throttle.retryAfterSeconds)).toEqual([
        20, 10, 10, 10,
      ]);
    });

    test("keeps nothing on an open, a renewal or a cut", async () => {
      const { call } = await callOf();
      const opened = call();
      expect(
        (await send({ op: "open", ...opened }, { headers: limited("7") }))
          .status,
      ).toBe(201);
      await send(
        { op: "renew", exchange_id: opened.exchange_id },
        { headers: limited("7") },
      );
      await send({ op: "cut", ...opened }, { headers: limited("7") });
      expect(throttles).toEqual([]);
    });

    test("one that cannot be kept is logged, and the release is answered the same", async () => {
      keepThrottle = async () => {
        throw new Error("storage down");
      };
      const { call } = await callOf();
      const released = await send(
        { op: "release", ...call() },
        { headers: limited("7") },
      );
      expect(released.status).toBe(200);
      expect(await released.json()).toEqual({ state: "released" });
      await Promise.all(keeping);
      expect(
        records.find((record) => record.message === "Provider 429 not kept")
          ?.fields,
      ).toEqual({ model: reserve.model, error: "Error" });
    });

    test("one for no such session keeps nothing, and the release is answered 404 as before", async () => {
      const { call } = await callOf();
      const missing = await send(
        {
          op: "release",
          ...call(),
          session_id: crypto.randomUUID(),
        },
        { headers: limited("7") },
      );
      expect(missing.status).toBe(404);
      await Promise.all(keeping);
      expect(await throttleRows()).toEqual([]);
    });
  });
});

describe("the judgment route", () => {
  const LUNA = {
    url: "https://decisions.example.invalid",
    headers: [["authorization", "Bearer judge-key"]] as Array<[string, string]>,
  };
  const TOKEN = "wej_judgment-token";

  /** A running judgment of a claimed session, holding TOKEN. */
  async function judging(settings: Record<string, unknown>) {
    const claim = await claimed(db, gateway);
    const workspaceId = crypto.randomUUID();
    await db.insert(schema.workspaces).values({
      id: workspaceId,
      slug: `judge-${workspaceId.slice(0, 8)}`,
      name: "judge",
      settings: { achievement_judge: settings },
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
      tokenHash: hashJudgmentToken(TOKEN),
    });
    const judged = createWorkerGateway({
      work: createPostgresWorkerUnitOfWork(db),
      catalog: testCatalog({
        repositories: {},
      }),
      checkpoints: acceptAllCheckpoints,
      judgments: {
        store: createPostgresJudgmentEgress(db),
        upstream: async () => LUNA,
      },
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 60_000,
      },
    });
    authorize = createEgressAuthorizer({
      gateway: judged,
      logger: createLogger({ sinks: [] }),
      token: AUTHORIZER_TOKEN,
    });
    return { claim, judgmentId };
  }

  test("a judgment token is granted under its judgment; its use lands on the judgment and the session's spend stays", async () => {
    const { claim, judgmentId } = await judging({
      connection_id: "luna-main",
    });
    const granted = await ask({ token: TOKEN, purpose: "judgment" });
    expect(granted.status).toBe(200);
    expect(await granted.json()).toEqual({
      judgment_id: judgmentId,
      upstream: LUNA,
    });

    const reported = await ask(
      {
        exchange_id: crypto.randomUUID(),
        judgment_id: judgmentId,
        usage: {
          model: "gpt-6-luna",
          input_tokens: 600,
          output_tokens: 3,
          cache_creation_input_tokens: 0,
          cache_creation_1h_input_tokens: 0,
          cache_read_input_tokens: 0,
          estimated: false,
        },
      },
      { path: EGRESS_USAGE_PATH },
    );
    expect(reported.status).toBe(200);
    expect(await reported.json()).toEqual({
      cost_usd: 0.00006,
      priced_by: "table",
    });
    const [ledger] = await db
      .select({
        calls: schema.achievementJudgments.calls,
        inputTokens: schema.achievementJudgments.inputTokens,
        costUsd: schema.achievementJudgments.costUsd,
      })
      .from(schema.achievementJudgments)
      .where(eq(schema.achievementJudgments.id, judgmentId));
    expect(ledger).toEqual({ calls: 1, inputTokens: 600, costUsd: 0.00006 });
    const [session] = await db
      .select({
        costUsd: schema.sessions.costUsd,
        providerTokens: schema.sessions.providerTokens,
      })
      .from(schema.sessions)
      .where(eq(schema.sessions.id, claim.session_id));
    expect(session).toEqual({ costUsd: 0, providerTokens: 0 });
    expect(await db.select().from(schema.providerUsage)).toEqual([]);
  });

  test("a judgment token is refused on every session route, and a session token on the judgment route", async () => {
    await judging({ connection_id: "luna-main" });
    for (const purpose of ["provider", "repository"]) {
      expect((await ask({ token: TOKEN, purpose })).status).toBe(401);
    }
    expect(
      (await ask({ token: TOKEN, purpose: "packages", registry: "npm" }))
        .status,
    ).toBe(401);
    expect(
      (await ask({ token: "wep_engine-token", purpose: "judgment" })).status,
    ).toBe(401);
  });

  test("a workspace past the day's judgment budget is refused", async () => {
    const { judgmentId } = await judging({
      connection_id: "luna-main",
      daily_budget_usd: 0.5,
    });
    const [judged] = await db
      .select({ workspaceId: schema.achievementJudgments.workspaceId })
      .from(schema.achievementJudgments)
      .where(eq(schema.achievementJudgments.id, judgmentId));
    if (!judged) throw new Error("no judgment");
    await db.insert(schema.achievementJudgmentUsage).values({
      exchangeId: crypto.randomUUID(),
      judgmentId,
      workspaceId: judged.workspaceId,
      inputTokens: 1,
      costUsd: 0.5,
    });
    const refused = await ask({ token: TOKEN, purpose: "judgment" });
    expect(refused.status).toBe(403);
    expect(await errorOf(refused)).toMatchObject({ code: "BUDGET_EXCEEDED" });
  });
});

describe("the judgment exchange route", () => {
  // A request of 40,000 bytes: the estimate is a quarter of it.
  const reserve = {
    model: "gpt-6-luna",
    input_tokens: 40_000,
    output_tokens: 1_000,
    cache_creation_input_tokens: 0,
    cache_creation_1h_input_tokens: 0,
    cache_read_input_tokens: 0,
    estimated: true,
  };
  let records: LogRecord[];
  let withLedgers: (request: Request) => Promise<Response>;

  beforeEach(() => {
    records = [];
    const logger = createLogger({
      sinks: [{ write: (record) => void records.push(record) }],
    });
    withLedgers = createEgressAuthorizer({
      gateway,
      logger,
      exchanges: providerExchangesOf({
        ledger: createProviderExchangeLedger(db, {
          admits: async () => admitsReservations({ costUsd: 25, tokens: null }),
        }),
        logger,
      }),
      judgmentExchanges: createJudgmentExchangeLedger(db),
      token: AUTHORIZER_TOKEN,
    });
  });

  function send(body: unknown) {
    return withLedgers(
      new Request(`http://authorizer.invalid${EGRESS_EXCHANGES_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${AUTHORIZER_TOKEN}`,
        },
        body: JSON.stringify(body),
      }),
    );
  }

  async function judgment() {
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
    return judgmentId;
  }

  async function rows() {
    return db
      .select({
        exchangeId: schema.achievementJudgmentExchanges.exchangeId,
        judgmentId: schema.achievementJudgmentExchanges.judgmentId,
        released: sql<boolean>`${schema.achievementJudgmentExchanges.releasedAt} IS NOT NULL`,
      })
      .from(schema.achievementJudgmentExchanges);
  }

  async function totals(judgmentId: string) {
    const [row] = await db
      .select({
        calls: schema.achievementJudgments.calls,
        inputTokens: schema.achievementJudgments.inputTokens,
        estimatedCalls: schema.achievementJudgments.estimatedCalls,
      })
      .from(schema.achievementJudgments)
      .where(eq(schema.achievementJudgments.id, judgmentId));
    return row;
  }

  test("an open makes the judgment's row once and repeating it extends it, without a session's ledger row", async () => {
    const judgmentId = await judgment();
    const open = {
      op: "open",
      exchange_id: crypto.randomUUID(),
      judgment_id: judgmentId,
      reserve,
    };
    const created = await send(open);
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ state: "open" });
    const again = await send(open);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ state: "open" });
    expect(await rows()).toEqual([
      { exchangeId: open.exchange_id, judgmentId, released: false },
    ]);
    expect(await db.select().from(schema.providerExchanges)).toEqual([]);
  });

  test("an unknown judgment is 404, another judgment's id 409, and a body of both owners 400", async () => {
    const judgmentId = await judgment();
    const exchangeId = crypto.randomUUID();
    const missing = await send({
      op: "open",
      exchange_id: exchangeId,
      judgment_id: crypto.randomUUID(),
      reserve,
    });
    expect(missing.status).toBe(404);
    expect(
      (
        await send({
          op: "open",
          exchange_id: exchangeId,
          judgment_id: judgmentId,
          reserve,
        })
      ).status,
    ).toBe(201);
    const other = await judgment();
    expect(
      (
        await send({
          op: "open",
          exchange_id: exchangeId,
          judgment_id: other,
          reserve,
        })
      ).status,
    ).toBe(409);
    const both = await send({
      op: "open",
      exchange_id: crypto.randomUUID(),
      judgment_id: judgmentId,
      session_id: crypto.randomUUID(),
      attempt_id: "att-1",
      reserve,
    });
    expect(both.status).toBe(400);
    expect(
      (
        await send({
          op: "renew",
          exchange_id: exchangeId,
          judgment_id: judgmentId,
        })
      ).status,
    ).toBe(400);
  });

  test("a release charges nothing; a cut settles the call at once as estimated and logs it, once", async () => {
    const judgmentId = await judgment();
    const released = {
      exchange_id: crypto.randomUUID(),
      judgment_id: judgmentId,
      reserve,
    };
    await send({ op: "open", ...released });
    const release = await send({ op: "release", ...released });
    expect(release.status).toBe(200);
    expect(await release.json()).toEqual({ state: "released" });

    const call = { ...released, exchange_id: crypto.randomUUID() };
    await send({ op: "open", ...call });
    const cut = await send({ op: "cut", ...call });
    expect(cut.status).toBe(200);
    expect(await cut.json()).toEqual({ state: "estimated" });
    expect(await totals(judgmentId)).toEqual({
      calls: 1,
      inputTokens: 10_000,
      estimatedCalls: 1,
    });
    const logged = records.filter(
      (record) =>
        record.message ===
        "Judgment exchange cut before its answer settled as estimated",
    );
    expect(
      logged.map(({ exchange_id, fields }) => ({ exchange_id, fields })),
    ).toEqual([
      {
        exchange_id: call.exchange_id,
        fields: { judgment_id: judgmentId, cost_usd: 0.001 },
      },
    ]);
    const again = await send({ op: "cut", ...call });
    expect(await again.json()).toEqual({ state: "settled" });
    expect((await totals(judgmentId))?.calls).toBe(1);
    expect(await rows()).toEqual([
      { exchangeId: released.exchange_id, judgmentId, released: true },
    ]);
  });

  test("an API without the judgment ledger answers a judgment's exchange 404, a session's as before", async () => {
    const judgmentId = await judgment();
    const logger = createLogger({ sinks: [] });
    const sessionOnly = createEgressAuthorizer({
      gateway,
      logger,
      exchanges: providerExchangesOf({
        ledger: createProviderExchangeLedger(db, {
          admits: async () => admitsReservations({ costUsd: 25, tokens: null }),
        }),
        logger,
      }),
      token: AUTHORIZER_TOKEN,
    });
    const post = (body: unknown) =>
      sessionOnly(
        new Request(`http://authorizer.invalid${EGRESS_EXCHANGES_PATH}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${AUTHORIZER_TOKEN}`,
          },
          body: JSON.stringify(body),
        }),
      );
    const judged = await post({
      op: "open",
      exchange_id: crypto.randomUUID(),
      judgment_id: judgmentId,
      reserve,
    });
    expect(judged.status).toBe(404);
    expect(await rows()).toEqual([]);
    const renewed = await post({
      op: "renew",
      exchange_id: crypto.randomUUID(),
    });
    expect(await renewed.json()).toEqual({ state: "gone" });
  });
});

describe("egressAuthorizerConfigFromEnv", () => {
  test("is off without both variables and refuses half a pair or a weak token", () => {
    expect(egressAuthorizerConfigFromEnv({})).toBeNull();
    expect(
      egressAuthorizerConfigFromEnv({
        EGRESS_AUTHORIZER_PORT: "3100",
        EGRESS_AUTHORIZER_TOKEN: AUTHORIZER_TOKEN,
      }),
    ).toEqual({ hostname: "0.0.0.0", port: 3100, token: AUTHORIZER_TOKEN });
    expect(() =>
      egressAuthorizerConfigFromEnv({ EGRESS_AUTHORIZER_PORT: "3100" }),
    ).toThrow(/set together/);
    expect(() =>
      egressAuthorizerConfigFromEnv({
        EGRESS_AUTHORIZER_TOKEN: AUTHORIZER_TOKEN,
      }),
    ).toThrow(/set together/);
    expect(() =>
      egressAuthorizerConfigFromEnv({
        EGRESS_AUTHORIZER_PORT: "3100",
        EGRESS_AUTHORIZER_TOKEN: "short",
      }),
    ).toThrow(/at least 32/);
    expect(() =>
      egressAuthorizerConfigFromEnv({
        EGRESS_AUTHORIZER_PORT: "http",
        EGRESS_AUTHORIZER_TOKEN: AUTHORIZER_TOKEN,
      }),
    ).toThrow(/not a port/);
  });
});

describe("the object store route's answers", () => {
  const signed = (withSigner = true) =>
    createEgressAuthorizer({
      gateway,
      logger: createLogger({ sinks: [] }),
      token: AUTHORIZER_TOKEN,
      ...(withSigner
        ? {
            objectStore: createObjectRouteSigner({
              bucket: "claude-sessions",
              credentials: {
                accessKeyId: "AKIDCONTROLHOST",
                secretAccessKey: "control-host-secret",
              },
              endpoint: "http://localstack.invalid:4566",
              region: "ap-northeast-1",
            }),
          }
        : {}),
    });
  const objectAsk = (
    authorizer: typeof authorize,
    token: string,
    method: string,
    target: string,
    headers: Array<[string, string]> = [],
  ) =>
    authorizer(
      new Request(`http://authorizer.invalid${EGRESS_AUTHORIZER_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${AUTHORIZER_TOKEN}`,
        },
        body: JSON.stringify({
          token,
          purpose: "object_store",
          request: { method, target, headers },
        }),
      }),
    );

  test("signs a request under the session's prefix with the API's own key", async () => {
    const claim = await claimed(db, gateway);
    const response = await objectAsk(
      signed(),
      claim.object_store.access.token,
      "PUT",
      `/claude-sessions/sessions/${claim.session_id}/x?x-id=PutObject`,
      [
        ["content-length", "4"],
        ["if-none-match", "*"],
      ],
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      upstream: { headers: Array<[string, string]> };
    };
    expect(body).toMatchObject({
      session_id: claim.session_id,
      attempt_id: claim.attempt_id,
      upstream: {
        url: "http://localstack.invalid:4566",
        target: `/claude-sessions/sessions/${claim.session_id}/x`,
      },
    });
    const headers = new Map(body.upstream.headers);
    expect(headers.get("authorization")).toContain(
      "Credential=AKIDCONTROLHOST/",
    );
    expect(headers.get("content-length")).toBe("4");
  });

  test("refuses what the session may not do, with the reason", async () => {
    const claim = await claimed(db, gateway);
    const token = claim.object_store.access.token;
    for (const [method, target] of [
      ["GET", "/claude-sessions/sessions/another-session/x"],
      ["GET", "/claude-sessions?list-type=2&prefix=sessions%2F"],
      ["DELETE", `/claude-sessions/sessions/${claim.session_id}/x`],
      ["PUT", `/claude-sessions/sessions/${claim.session_id}/x?legal-hold`],
    ] as const) {
      const response = await objectAsk(signed(), token, method, target, [
        ["content-length", "0"],
      ]);
      expect(`${method} ${target} ${response.status}`).toBe(
        `${method} ${target} 403`,
      );
      expect(await response.text()).not.toContain("AKIDCONTROLHOST");
    }
  });

  test("each token opens its own route and no other", async () => {
    const claim = await claimed(db, gateway);
    const target = `/claude-sessions/sessions/${claim.session_id}/x`;
    const repository = claim.workspace.repository?.access;
    if (repository === undefined) throw new Error("no repository token");
    for (const token of [
      claim.runtime_config.provider.auth.token,
      repository.token,
      "weo_unknown",
    ]) {
      expect((await objectAsk(signed(), token, "GET", target)).status).toBe(
        401,
      );
    }
    expect(
      (
        await ask({
          token: claim.object_store.access.token,
          purpose: "provider",
        })
      ).status,
    ).toBe(401);
  });

  test("an API with no object store answers 503, and only for a live token", async () => {
    const claim = await claimed(db, gateway);
    const target = `/claude-sessions/sessions/${claim.session_id}/x`;
    expect(
      (
        await objectAsk(
          signed(false),
          claim.object_store.access.token,
          "GET",
          target,
        )
      ).status,
    ).toBe(503);
    expect(
      (await objectAsk(signed(false), "weo_unknown", "GET", target)).status,
    ).toBe(401);
  });

  test("refuses a request line it cannot read", async () => {
    const claim = await claimed(db, gateway);
    const token = claim.object_store.access.token;
    const target = `/claude-sessions/sessions/${claim.session_id}/x`;
    expect((await objectAsk(signed(), token, "get", target)).status).toBe(400);
    expect(
      (
        await objectAsk(
          signed(),
          token,
          "GET",
          target,
          Array.from({ length: 33 }, (_, i) => [`x-amz-meta-${i}`, "v"]),
        )
      ).status,
    ).toBe(400);
    expect((await ask({ token, purpose: "object_store" })).status).toBe(400);
  });

  describe("the mark on its grant", () => {
    const OWN = ["postgres", "172.20.0.2", "api"];
    const marking = (
      endpoint: string,
      network: "public" | "private" | "refused" | null,
      deny: readonly string[] | null = OWN,
      // The host:port the judgment is of: the signer's own, as wired.
      hostPort = hostPortOf(new URL(endpoint)),
    ) =>
      createEgressAuthorizer({
        gateway,
        logger: createLogger({ sinks: [] }),
        token: AUTHORIZER_TOKEN,
        objectStore: createObjectRouteSigner({
          bucket: "claude-sessions",
          credentials: { accessKeyId: "AKIDCONTROLHOST", secretAccessKey: "x" },
          endpoint,
          region: "ap-northeast-1",
        }),
        objectStoreAt: {
          hostPort,
          network: () => network,
          deny: async () => deny,
        },
        // Every other private grant is asked again after it connects; the
        // object store's is not, as that list names the object store.
        privateDeny: async () => [...OWN, "seaweedfs"],
      });
    const upstreamOf = async (
      authorizer: typeof authorize,
      features: string,
    ) => {
      const claim = await claimed(db, gateway);
      const response = await authorizer(
        new Request(`http://authorizer.invalid${EGRESS_AUTHORIZER_PATH}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${AUTHORIZER_TOKEN}`,
            [EGRESS_FEATURES_HEADER]: features,
          },
          body: JSON.stringify({
            token: claim.object_store.access.token,
            purpose: "object_store",
            request: {
              method: "GET",
              target: `/claude-sessions/sessions/${claim.session_id}/x`,
              headers: [],
            },
          }),
        }),
      );
      const body = (await response.json()) as {
        upstream?: Record<string, unknown>;
      };
      if (response.status !== 200) return { status: response.status, body };
      const { url, allow, deny, recheck } = body.upstream ?? {};
      return { url, allow, deny, recheck };
    };
    const ROUTES = "registered-upstream,registered-upstream-routes";

    test("a private store is marked private with every own host but itself, and is not asked again", async () => {
      expect(
        await upstreamOf(marking("http://seaweedfs:8333", "private"), ROUTES),
      ).toEqual({
        url: "http://seaweedfs:8333",
        allow: "private",
        deny: OWN,
        recheck: undefined,
      });
    });

    // The store's own address is left off its deny list, so the mark opens
    // whatever container the store's name answers with: at the store's
    // host:port, and nowhere else on it.
    test("the mark is for the store's one host:port, and a URL signed for another port or another host of it gets none, private or public", async () => {
      for (const [endpoint, network, judged] of [
        ["http://seaweedfs:8333", "private", "seaweedfs:9000"],
        ["http://seaweedfs:8333", "private", "localstack:8333"],
        ["http://seaweedfs", "private", "seaweedfs:8333"],
        ["https://s3.ap-northeast-1.amazonaws.com", "public", "s3:443"],
        ["https://s3.ap-northeast-1.amazonaws.com:8443", "public", "s3:443"],
      ] as const) {
        expect([
          endpoint,
          judged,
          await upstreamOf(marking(endpoint, network, OWN, judged), ROUTES),
        ]).toEqual([
          endpoint,
          judged,
          {
            url: endpoint,
            allow: undefined,
            deny: undefined,
            recheck: undefined,
          },
        ]);
      }
      // The same store judged at the host:port it is signed for is marked,
      // a default port written or not.
      for (const [endpoint, judged] of [
        ["http://seaweedfs:8333", "seaweedfs:8333"],
        ["http://seaweedfs", "seaweedfs:80"],
        ["http://SeaweedFS.:8333", "seaweedfs:8333"],
      ] as const) {
        expect([
          endpoint,
          await upstreamOf(marking(endpoint, "private", OWN, judged), ROUTES),
        ]).toMatchObject([endpoint, { allow: "private", deny: OWN }]);
      }
    });

    test("a public https store is marked public_https; public plain http and a store judged as never reached are not marked", async () => {
      expect(
        await upstreamOf(
          marking("https://s3.ap-northeast-1.amazonaws.com", "public"),
          ROUTES,
        ),
      ).toMatchObject({ allow: "public_https", deny: OWN });
      for (const [endpoint, network] of [
        ["http://storage.example.com", "public"],
        ["http://seaweedfs:8333", "refused"],
        ["https://s3.ap-northeast-1.amazonaws.com", "refused"],
      ] as const) {
        expect([
          endpoint,
          await upstreamOf(marking(endpoint, network), ROUTES),
        ]).toEqual([
          endpoint,
          {
            url: endpoint,
            allow: undefined,
            deny: undefined,
            recheck: undefined,
          },
        ]);
      }
    });

    // No mark to refuse yet: the proxy is told to ask again, not handed a
    // grant it would refuse for good.
    test("a store with no judgment yet is 503, never a grant without a mark, and the proxy may ask again", async () => {
      for (const endpoint of [
        "http://seaweedfs:8333",
        "https://s3.ap-northeast-1.amazonaws.com",
      ]) {
        expect(await upstreamOf(marking(endpoint, null), ROUTES)).toMatchObject(
          {
            status: 503,
            body: {
              error: {
                code: "BACKEND_UNAVAILABLE",
                retryable: true,
                details: { reason_code: "object_store_unjudged" },
              },
            },
          },
        );
      }
    });

    test("a proxy that does not keep to the marks on every route is sent none, judged or not", async () => {
      for (const network of ["private", null] as const) {
        expect(
          await upstreamOf(
            marking("http://seaweedfs:8333", network),
            "registered-upstream,registered-private-upstream,registered-public-deny",
          ),
        ).toEqual({
          url: "http://seaweedfs:8333",
          allow: undefined,
          deny: undefined,
          recheck: undefined,
        });
      }
    });

    test("own hosts it cannot tell are 503, never a grant without them, and the proxy may ask again", async () => {
      for (const deny of [null, []]) {
        expect(
          await upstreamOf(
            marking("http://seaweedfs:8333", "private", deny),
            ROUTES,
          ),
        ).toMatchObject({
          status: 503,
          body: {
            error: {
              retryable: true,
              details: { reason_code: "private_deny_unavailable" },
            },
          },
        });
      }
    });
  });
});

describe("egress authorizer: a repository's grant", () => {
  test("is asked with what the proxy keeps to, so a git host is marked for one that keeps the marks on every route", async () => {
    const asked: unknown[] = [];
    const refuse = async () => {
      throw new Error("not this route");
    };
    authorize = createEgressAuthorizer({
      gateway: {
        authorizeEgress: (async (request: unknown) => {
          asked.push(request);
          return {
            session_id: "s",
            attempt_id: "a",
            upstream: { url: "https://git.example.com/o/r.git", headers: [] },
          };
        }) as never,
        authorizeObjectAccess: refuse,
        authorizeMeteredCallEgress: async () => null,
        recordMeteredCallUsage: refuse,
        authorizePackagesEgress: refuse,
        recordProviderUsage: refuse,
        authorizeJudgmentEgress: refuse,
        recordJudgmentUsage: refuse,
        authorizeMcpEgress: refuse,
      },
      logger: createLogger({ sinks: [] }),
      token: AUTHORIZER_TOKEN,
    });
    const body = { token: "t", purpose: "repository" };
    for (const features of [
      "registered-upstream,registered-private-upstream,registered-public-deny,registered-upstream-routes",
      "",
    ]) {
      expect(
        (await ask(body, { headers: { [EGRESS_FEATURES_HEADER]: features } }))
          .status,
      ).toBe(200);
    }
    expect(asked).toEqual([
      {
        ...body,
        registeredPrivateUpstream: true,
        registeredPublicDeny: true,
        registeredUpstreamRoutes: true,
      },
      {
        ...body,
        registeredPrivateUpstream: false,
        registeredPublicDeny: false,
        registeredUpstreamRoutes: false,
      },
    ]);
  });
});

describe("egress authorizer: where a redirect or an LFS object is followed", () => {
  const SAVED = ["objects.example.com:443", "[fd00::1]:8443"];
  const granted = async () => ({
    session_id: "s",
    attempt_id: "a",
    upstream: { url: "https://registry.npmjs.org", headers: [] },
  });
  const following = (
    hosts?: () => Promise<readonly string[]>,
    packages: () => Promise<unknown> = granted,
  ) => {
    const refuse = async () => {
      throw new Error("not this route");
    };
    authorize = createEgressAuthorizer({
      gateway: {
        authorizeEgress: granted,
        authorizeObjectAccess: refuse,
        authorizeMeteredCallEgress: async () => null,
        recordMeteredCallUsage: refuse,
        authorizePackagesEgress: packages as typeof granted,
        recordProviderUsage: refuse,
        authorizeJudgmentEgress: refuse,
        recordJudgmentUsage: refuse,
        authorizeMcpEgress: refuse,
      },
      logger: createLogger({ sinks: [] }),
      token: AUTHORIZER_TOKEN,
      ...(hosts === undefined ? {} : { packagesRedirectHosts: hosts }),
    });
  };
  const redirectHostsOf = async (body: unknown, features: string) => {
    const response = await ask(body, {
      headers: { [EGRESS_FEATURES_HEADER]: features },
    });
    const grant = (await response.json()) as { redirect_hosts?: unknown };
    return { status: response.status, redirect_hosts: grant.redirect_hosts };
  };
  const PACKAGES = { token: "t", purpose: "packages", registry: "npm" };
  const REPOSITORY = { token: "t", purpose: "repository" };
  const KEEPS = "registered-upstream-routes,registered-redirects";

  test("a packages question is passed on with the proxy's id for the exchange asking", async () => {
    const asked: unknown[] = [];
    following(undefined, async (...request: unknown[]) => {
      asked.push(...request);
      return granted();
    });
    const exchangeId = crypto.randomUUID();
    await ask(PACKAGES, { headers: { "x-werft-exchange-id": exchangeId } });
    await ask(
      { ...PACKAGES, registry: "tools-github" },
      { headers: { [EGRESS_FEATURES_HEADER]: "tool-files" } },
    );
    expect(asked).toMatchObject([
      { registry: "npm", exchangeId, toolFiles: false },
      { registry: "tools-github", toolFiles: true },
    ]);
  });

  test("a packages grant and a repository grant name the saved hosts to a proxy that follows only those", async () => {
    following(async () => SAVED);
    for (const body of [PACKAGES, REPOSITORY]) {
      expect(await redirectHostsOf(body, KEEPS)).toEqual({
        status: 200,
        redirect_hosts: SAVED,
      });
    }
  });

  test("a proxy that follows its own list is sent none", async () => {
    following(async () => SAVED);
    for (const body of [PACKAGES, REPOSITORY]) {
      for (const features of [
        "registered-upstream-routes",
        "registered-redirects-v2",
        "",
      ]) {
        expect(await redirectHostsOf(body, features)).toEqual({
          status: 200,
          redirect_hosts: undefined,
        });
      }
    }
  });

  test("a list a saved value blocks, or one that cannot be read, is followed to nowhere", async () => {
    for (const key of ["packages_redirect_hosts", null]) {
      following(async () => {
        throw new InstallationConfigUnavailableError(key);
      });
      for (const body of [PACKAGES, REPOSITORY]) {
        expect(await redirectHostsOf(body, KEEPS)).toEqual({
          status: 200,
          redirect_hosts: [],
        });
      }
    }
  });

  test("an API wired without the list names none", async () => {
    following();
    expect(await redirectHostsOf(PACKAGES, KEEPS)).toEqual({
      status: 200,
      redirect_hosts: undefined,
    });
  });

  test("a release age that cannot be read refuses the packages grant with a 503, and leaves a repository grant its answer", async () => {
    following(undefined, async () => {
      throw new InstallationConfigUnavailableError(
        "packages_min_release_age_days",
      );
    });
    const packages = await ask(PACKAGES);
    expect(packages.status).toBe(503);
    expect(JSON.stringify(await packages.json())).toContain(
      "BACKEND_UNAVAILABLE",
    );
    expect((await ask(REPOSITORY)).status).toBe(200);
  });
});

describe("egress authorizer: remote MCP", () => {
  const RECEIPT = "0a1b2c3d-0000-5000-8000-000000000001";
  function withMcp(
    answer: (request: unknown) => Promise<unknown>,
  ): (request: Request) => Promise<Response> {
    const refuse = async () => {
      throw new Error("not this route");
    };
    return createEgressAuthorizer({
      gateway: {
        authorizeEgress: refuse,
        authorizeObjectAccess: refuse,
        authorizeMeteredCallEgress: async () => null,
        recordMeteredCallUsage: refuse,
        authorizePackagesEgress: refuse,
        recordProviderUsage: refuse,
        authorizeJudgmentEgress: refuse,
        recordJudgmentUsage: refuse,
        authorizeMcpEgress: answer as never,
      },
      logger: createLogger({ sinks: [] }),
      token: AUTHORIZER_TOKEN,
    });
  }
  const body = {
    token: "wem_token",
    purpose: "mcp",
    server: "fake",
    rpc: { method: "tools/call", tool: "whoami" },
  };

  test("passes the server and call through, a regrant flagged", async () => {
    const asked: unknown[] = [];
    authorize = withMcp(async (request) => {
      asked.push(request);
      return {
        session_id: "s",
        attempt_id: "a",
        upstream: { url: "u", headers: [] },
      };
    });
    expect((await ask(body)).status).toBe(200);
    expect((await ask({ ...body, regrant: true })).status).toBe(200);
    expect(asked).toEqual([
      {
        ...body,
        regrant: false,
        toolInput: false,
        registeredUpstream: false,
        registeredPrivateUpstream: false,
        registeredPublicDeny: false,
      },
      {
        ...body,
        regrant: true,
        toolInput: false,
        registeredUpstream: false,
        registeredPrivateUpstream: false,
        registeredPublicDeny: false,
      },
    ]);

    await ask(body, { headers: { "x-werft-mcp-session-account": "a1" } });
    expect(asked[2]).toMatchObject({ sessionAccount: "a1" });

    await ask({ ...body, part: "docs" });
    expect(asked[3]).toMatchObject({ server: "fake", part: "docs" });
  });

  test("passes the answer a call carries to its server's question on as it came", async () => {
    const asked: unknown[] = [];
    authorize = withMcp(async (request) => {
      asked.push(request);
      return {
        session_id: "s",
        attempt_id: "a",
        upstream: { url: "u", headers: [] },
      };
    });
    const confirm = {
      key: "confirm",
      field: "approval_choice",
      choice: "ALLOW_ONCE",
      state_sha256: null,
      call_sha256: crypto.randomUUID().replaceAll("-", "").repeat(2),
    };
    expect((await ask({ ...body, confirm })).status).toBe(200);
    expect(asked).toMatchObject([{ confirm }]);
  });

  test("[보안] passes what the proxy says of a call's input and exchange, and takes no other form of it", async () => {
    const asked: Record<string, unknown>[] = [];
    authorize = withMcp(async (request) => {
      asked.push(request as unknown as Record<string, unknown>);
      return {
        session_id: "s",
        attempt_id: "a",
        upstream: { url: "u", headers: [] },
      };
    });
    const digest = "ab".repeat(32);
    const exchange = crypto.randomUUID();
    const told = (features: string, input: string, id: string) =>
      ask(body, {
        headers: {
          [EGRESS_FEATURES_HEADER]: features,
          "x-werft-tool-input": input,
          "x-werft-exchange-id": id,
        },
      });
    expect((await told("x,tool-input", digest, exchange)).status).toBe(200);
    expect((await told("tool-input-v2", "1", "1")).status).toBe(200);
    expect(asked[0]).toMatchObject({
      toolInput: true,
      inputHash: digest,
      exchangeId: exchange,
    });
    for (const name of ["toolInput", "inputHash", "exchangeId"]) {
      expect(asked[1]?.[name] ?? false).toBe(false);
    }
    const named = (features: string, folder?: string) =>
      ask(body, {
        headers: {
          [EGRESS_FEATURES_HEADER]: features,
          ...(folder === undefined ? {} : { "x-werft-tool-folder": folder }),
        },
      });
    await named("tool-folder", "f1");
    await named("tool-folder");
    await named("tool-input", "f1");
    expect(asked.slice(2).map(({ toolFolder }) => toolFolder)).toEqual([
      "f1",
      null,
      undefined,
    ]);
  });

  test("says whether the proxy keeps to the registered-upstream mark", async () => {
    const asked: unknown[] = [];
    authorize = withMcp(async (request) => {
      asked.push(
        (request as { registeredUpstream: boolean }).registeredUpstream,
      );
      return {
        session_id: "s",
        attempt_id: "a",
        upstream: { url: "u", headers: [] },
      };
    });
    // A comma list: a later feature beside it keeps the mark's.
    for (const features of [
      "registered-upstream",
      "registered-upstream,x",
      " later-feature ,  registered-upstream ",
      "registered-upstream-v2",
      "x,y",
      "",
    ]) {
      expect(
        (
          await ask(body, {
            headers: { [EGRESS_FEATURES_HEADER]: features },
          })
        ).status,
      ).toBe(200);
    }
    expect(asked).toEqual([true, true, true, false, false, false]);
  });

  test("says whether the proxy keeps to the private mark, for a workspace server's deny list", async () => {
    const asked: unknown[] = [];
    authorize = withMcp(async (request) => {
      asked.push(
        (request as { registeredPrivateUpstream: boolean })
          .registeredPrivateUpstream,
      );
      return {
        session_id: "s",
        attempt_id: "a",
        upstream: { url: "u", headers: [] },
      };
    });
    for (const features of [
      "registered-upstream,registered-private-upstream",
      "registered-upstream",
      "registered-private-upstream-v2",
    ]) {
      expect(
        (
          await ask(body, {
            headers: { [EGRESS_FEATURES_HEADER]: features },
          })
        ).status,
      ).toBe(200);
    }
    expect(asked).toEqual([true, false, false]);
  });

  test("says whether the proxy reads a deny list on a public grant", async () => {
    const asked: unknown[] = [];
    authorize = withMcp(async (request) => {
      asked.push(
        (request as { registeredPublicDeny: boolean }).registeredPublicDeny,
      );
      return {
        session_id: "s",
        attempt_id: "a",
        upstream: { url: "u", headers: [] },
      };
    });
    for (const features of [
      "registered-upstream,registered-private-upstream,registered-public-deny",
      " registered-public-deny ",
      "registered-upstream,registered-private-upstream",
      "registered-public-deny-v2",
    ]) {
      expect(
        (
          await ask(body, {
            headers: { [EGRESS_FEATURES_HEADER]: features },
          })
        ).status,
      ).toBe(200);
    }
    expect(asked).toEqual([true, true, false, false]);
  });

  test("a refusal carries its receipt id, and only one with a receipt does", async () => {
    authorize = withMcp(async (request) => {
      const { rpc } = request as { rpc: { tool: string | null } };
      throw rpc.tool === "whoami"
        ? new WorkerGatewayError(403, "CREDENTIAL_UNBOUND", "unbound", RECEIPT)
        : new WorkerGatewayError(403, "FORBIDDEN", "not pinned");
    });
    const refused = await ask(body);
    expect(refused.status).toBe(403);
    expect(await errorOf(refused)).toEqual(
      authorizerError({
        code: "CREDENTIAL_UNBOUND",
        message: "unbound",
        details: { receipt_id: RECEIPT },
      }),
    );
    const other = await ask({
      ...body,
      rpc: { method: "tools/call", tool: "x" },
    });
    expect(await errorOf(other)).toEqual(
      authorizerError({ code: "FORBIDDEN", message: "not pinned" }),
    );
  });

  test("a GitHub refusal names its reason code to the proxy", async () => {
    const refuse = async () => {
      throw new Error("not this route");
    };
    authorize = createEgressAuthorizer({
      gateway: {
        authorizeEgress: async () => {
          throw new WorkerGatewayError(
            409,
            "GITHUB_REFUSED",
            "unsupported",
            undefined,
            "github_settings_unsupported",
          );
        },
        authorizeObjectAccess: refuse,
        authorizeMeteredCallEgress: async () => null,
        recordMeteredCallUsage: refuse,
        authorizePackagesEgress: refuse,
        recordProviderUsage: refuse,
        authorizeJudgmentEgress: refuse,
        recordJudgmentUsage: refuse,
        authorizeMcpEgress: refuse,
      },
      logger: createLogger({ sinks: [] }),
      token: AUTHORIZER_TOKEN,
    });
    const refused = await ask({ token: "t", purpose: "repository" });
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toEqual(
      authorizerError({
        code: "GITHUB_REFUSED",
        message: "unsupported",
        details: { reason_code: "github_settings_unsupported" },
      }),
    );
  });

  test("a packages_off refusal carries the agent and its cause to the proxy beside the reason code", async () => {
    const refuse = async () => {
      throw new Error("not this route");
    };
    authorize = createEgressAuthorizer({
      gateway: {
        authorizeEgress: refuse,
        authorizeObjectAccess: refuse,
        authorizeMeteredCallEgress: async () => null,
        recordMeteredCallUsage: refuse,
        authorizePackagesEgress: async () => {
          throw new WorkerGatewayError(
            403,
            "FORBIDDEN",
            "The public package registries are off for this session's agent",
            undefined,
            "packages_off",
            undefined,
            {
              agent_id: "0b7c6d5e-4f3a-4b2c-9d1e-0f9a8b7c6d5e",
              cause: "agent_deleted",
              // The gateway's details never rename the reason code.
              reason_code: "other",
            },
          );
        },
        recordProviderUsage: refuse,
        authorizeJudgmentEgress: refuse,
        recordJudgmentUsage: refuse,
        authorizeMcpEgress: refuse,
      },
      logger: createLogger({ sinks: [] }),
      token: AUTHORIZER_TOKEN,
    });
    const refused = await ask({
      token: "t",
      purpose: "packages",
      registry: "npm",
    });
    expect(refused.status).toBe(403);
    expect(await errorOf(refused)).toEqual(
      authorizerError({
        code: "FORBIDDEN",
        message:
          "The public package registries are off for this session's agent",
        details: {
          agent_id: "0b7c6d5e-4f3a-4b2c-9d1e-0f9a8b7c6d5e",
          cause: "agent_deleted",
          reason_code: "packages_off",
        },
      }),
    );
  });

  test("refuses a server name the route could not have sent", async () => {
    authorize = withMcp(async () => ({}));
    for (const bad of [
      { ...body, server: "a__b" },
      { ...body, server: "Fake" },
      { ...body, rpc: { method: "tools/call" } },
      { ...body, rpc: { method: "", tool: null } },
    ]) {
      expect((await ask(bad)).status).toBe(400);
    }
  });
});

describe("egress authorizer: an MCP server's own refusal", () => {
  function withRecorder(
    record?: (report: unknown) => Promise<unknown>,
  ): (request: Request) => Promise<Response> {
    const refuse = async () => {
      throw new Error("not this route");
    };
    return createEgressAuthorizer({
      gateway: {
        authorizeEgress: refuse,
        authorizeObjectAccess: refuse,
        authorizeMeteredCallEgress: async () => null,
        recordMeteredCallUsage: refuse,
        authorizePackagesEgress: refuse,
        recordProviderUsage: refuse,
        authorizeJudgmentEgress: refuse,
        recordJudgmentUsage: refuse,
        authorizeMcpEgress: refuse,
        ...(record === undefined
          ? {}
          : { recordMcpServerRefusal: record as never }),
      },
      logger: createLogger({ sinks: [] }),
      token: proxyBearer,
    });
  }
  const proxyBearer = `${crypto.randomUUID()}${crypto.randomUUID()}`;
  const PATH = "/mcp-server-refusals";
  const post = (body: unknown, bearer: string | null = proxyBearer) =>
    ask(body, { path: PATH, bearer });
  const report = (token: string) => ({
    token,
    server: "linear",
    method: "tools/call",
    tool: "create_issue",
    status: 401,
  });

  test("hands the report to the gateway as sent and answers its outcome", async () => {
    const token = `wet_${crypto.randomUUID()}`;
    const seen: unknown[] = [];
    authorize = withRecorder(async (asked) => {
      seen.push(asked);
      return "recorded";
    });
    const forbidden = { ...report(token), status: 403, tool: null };
    for (const sent of [report(token), forbidden]) {
      const response = await post(sent);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ outcome: "recorded" });
    }
    expect(seen).toEqual([report(token), forbidden]);
  });

  test("a report that is not one of a 401 or 403, or not the proxy's, never reaches the gateway", async () => {
    const token = `wet_${crypto.randomUUID()}`;
    const seen: unknown[] = [];
    authorize = withRecorder(async (asked) => {
      seen.push(asked);
      return "recorded";
    });
    for (const bad of [
      { ...report(token), status: 500 },
      { ...report(token), status: 200 },
      { ...report(token), server: "a__b" },
      { ...report(token), session_id: crypto.randomUUID() },
      { ...report(token), tool: undefined },
      "not json",
    ]) {
      expect([bad, (await post(bad)).status]).toEqual([bad, 400]);
    }
    expect((await post(report(token), crypto.randomUUID())).status).toBe(401);
    expect((await post(report(token), null)).status).toBe(401);
    expect(seen).toEqual([]);
  });

  test("a token the gateway refuses is answered with its refusal", async () => {
    authorize = withRecorder(async () => {
      throw new WorkerGatewayError(
        403,
        "FORBIDDEN",
        "The attempt this token belongs to no longer owns its session",
      );
    });
    const response = await post(report(`wet_${crypto.randomUUID()}`));
    expect(response.status).toBe(403);
    expect((await errorOf(response)).code).toBe("FORBIDDEN");
  });

  test("an API without the recorder answers 404, as an older one does", async () => {
    authorize = withRecorder();
    const response = await post(report(`wet_${crypto.randomUUID()}`));
    expect(response.status).toBe(404);
  });

  test("on the gateway, a token no attempt holds is refused and nothing is kept", async () => {
    // The suite's own authorizer, over the real gateway and its bearer.
    const response = await ask(report(`wet_${crypto.randomUUID()}`), {
      path: PATH,
    });
    expect(response.status).toBe(401);
    const [kept] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.receipts)
      .where(eq(schema.receipts.operation, "call_mcp"));
    expect(kept?.n).toBe(0);
  });
});

describe("egress authorizer: the tools an MCP server listed to a session", () => {
  const PATH = "/mcp-tool-lists";
  const report = () => ({
    token: `wet_${crypto.randomUUID()}`,
    server: "linear",
    account: crypto.randomUUID(),
    tools: [{ name: "create_issue", readOnly: false }],
  });

  test("a list goes to the gateway as sent, one of more than 16 KiB too", async () => {
    const seen: unknown[] = [];
    authorize = createEgressAuthorizer({
      gateway: {
        ...gateway,
        recordMcpToolList: async (list) => {
          seen.push(list);
          return "noted";
        },
      },
      logger: createLogger({ sinks: [] }),
      token: AUTHORIZER_TOKEN,
    });
    const long = {
      ...report(),
      part: "docs",
      tools: Array.from({ length: 600 }, (_, n) => ({
        name: `tool_${n}`,
        readOnly: true,
      })),
    };
    expect(JSON.stringify(long).length).toBeGreaterThan(16 * 1024);
    for (const sent of [report(), long]) {
      expect((await ask(sent, { path: PATH })).status).toBe(200);
      expect(seen.pop()).toEqual(sent);
    }

    const refused: [unknown, number][] = [
      [{ ...report(), server: "a__b" }, 400],
      [{ ...report(), session_id: crypto.randomUUID() }, 400],
      [
        {
          ...report(),
          tools: [{ name: "a", readOnly: true, description: "text" }],
        },
        400,
      ],
      ["not json", 400],
      [{ ...report(), account: "x".repeat(70 * 1024) }, 413],
    ];
    for (const [bad, status] of refused) {
      expect((await ask(bad, { path: PATH })).status).toBe(status);
    }
    expect(
      (await ask(report(), { path: PATH, bearer: crypto.randomUUID() })).status,
    ).toBe(401);
    expect(seen).toEqual([]);
  });

  test("on the gateway, a token no attempt holds is refused", async () => {
    expect((await ask(report(), { path: PATH })).status).toBe(401);
  });
});

describe("the budget account an open holds its call on", () => {
  const reserve = {
    model: "claude-opus-5",
    input_tokens: 900,
    output_tokens: 4_096,
    cache_creation_input_tokens: 0,
    cache_creation_1h_input_tokens: 0,
    cache_read_input_tokens: 0,
    estimated: true,
  };
  const PERSON = "11111111-1111-4111-8111-111111111111";
  const ACCOUNT = "44444444-4444-4444-8444-444444444444";
  const proxyAuth = "p".repeat(48);
  const choice = {
    rootKind: "user",
    owner: { kind: "user", userId: PERSON },
  } as const;

  function authorizerWith(
    open: ProviderExchangeLedger["open"],
    records: LogRecord[] = [],
    recordAccountRefusal?: ProviderExchangeDeps["recordAccountRefusal"],
    recordSessionRefusal?: ProviderExchangeDeps["recordSessionRefusal"],
  ) {
    const seen: { op: string; input: ProviderExchangeInput }[] = [];
    const asked: {
      exchangeId: string;
      sessionId: string;
      attemptId: string;
      title?: boolean;
    }[] = [];
    const logger = createLogger({
      sinks: [{ write: (record) => void records.push(record) }],
    });
    const handle = createEgressAuthorizer({
      gateway,
      logger,
      exchanges: providerExchangesOf({
        ledger: {
          open: async (input) => {
            seen.push({ op: "open", input });
            return open(input);
          },
          renew: async () => "open",
          release: async (input) => {
            seen.push({ op: "release", input });
            return "released";
          },
          cut: async (input) => {
            seen.push({ op: "cut", input });
            return { outcome: "estimated", costUsd: 0.25 };
          },
        },
        logger,
        budgetOf: async (call) => {
          asked.push(call);
          return { choice, turnId: "3" };
        },
        ...(recordAccountRefusal === undefined ? {} : { recordAccountRefusal }),
        ...(recordSessionRefusal === undefined ? {} : { recordSessionRefusal }),
      }),
      token: proxyAuth,
    });
    const send = (body: unknown, extra: Record<string, string> = {}) =>
      handle(
        new Request(`http://authorizer.invalid${EGRESS_EXCHANGES_PATH}`, {
          method: "POST",
          headers: {
            ...extra,
            "content-type": "application/json",
            authorization: `Bearer ${proxyAuth}`,
          },
          body: JSON.stringify(body),
        }),
      );
    return { send, seen, asked };
  }

  const call = {
    exchange_id: "55555555-5555-4555-8555-555555555555",
    session_id: "66666666-6666-4666-8666-666666666666",
    attempt_id: "att-1",
    reserve,
  };

  test("an open passes the chosen account; a release asks for none", async () => {
    const { send, seen, asked } = authorizerWith(async () => ({
      outcome: "created",
    }));
    expect((await send({ op: "open", ...call })).status).toBe(201);
    expect((await send({ op: "release", ...call })).status).toBe(200);
    expect(asked).toEqual([
      {
        exchangeId: call.exchange_id,
        sessionId: call.session_id,
        attemptId: call.attempt_id,
      },
    ]);
    expect(seen.map(({ op, input }) => [op, input.budget])).toEqual([
      ["open", choice],
      ["release", undefined],
    ]);
  });

  // A title call is held on the session's account: its first turn's.
  test("a title call's open asks for the session's account, not the running turn's", async () => {
    const { send, seen, asked } = authorizerWith(async () => ({
      outcome: "created",
    }));
    const title = { [EGRESS_EXCHANGE_CALL_HEADER]: "title" };
    expect((await send({ op: "open", ...call }, title)).status).toBe(201);
    expect(asked).toEqual([
      {
        exchangeId: call.exchange_id,
        sessionId: call.session_id,
        attemptId: call.attempt_id,
        title: true,
      },
    ]);
    expect(seen.map(({ op, input }) => [op, input.budget])).toEqual([
      ["open", choice],
    ]);
    // Any other value is an engine call's open, charged to its turn.
    const other = { [EGRESS_EXCHANGE_CALL_HEADER]: "engine" };
    expect((await send({ op: "open", ...call }, other)).status).toBe(201);
    expect(asked[1]).toEqual({
      exchangeId: call.exchange_id,
      sessionId: call.session_id,
      attemptId: call.attempt_id,
    });
  });

  test("an account's refusal is BUDGET_EXCEEDED, logged with the side, root kind and account", async () => {
    const records: LogRecord[] = [];
    const { send } = authorizerWith(
      async () => ({
        outcome: "budget_exceeded",
        by: "account",
        accountId: ACCOUNT as BudgetAccountId,
        owner: "user",
      }),
      records,
    );
    const refused = await send({ op: "open", ...call });
    expect(refused.status).toBe(403);
    expect((await errorOf(refused)).code).toBe("BUDGET_EXCEEDED");
    const logged = records.find(
      (record) => record.message === "Provider exchange refused for the budget",
    );
    expect(logged).toMatchObject({
      session_id: call.session_id,
      attempt_id: call.attempt_id,
      turn_id: "3",
    });
    expect(logged?.fields).toEqual({
      refused_by: "account",
      budget_root_kind: "user",
      budget_account_id: ACCOUNT,
    });
  });

  test("an open other calls hold the budget of is told held when its proxy waits, and refused as before when it does not", async () => {
    const kept: unknown[] = [];
    const { send } = authorizerWith(
      async () => ({
        outcome: "budget_exceeded",
        by: "account",
        accountId: ACCOUNT as BudgetAccountId,
        owner: "agent",
        budgetHeld: true,
      }),
      [],
      async (input) => {
        kept.push(input);
        return "recorded";
      },
    );
    const waits = { [EGRESS_BUDGET_WAIT_HEADER]: "1" };
    const held = await send({ op: "open", ...call }, waits);
    expect(held.status).toBe(200);
    expect(await held.json()).toEqual({ state: "held" });
    expect(kept).toEqual([]);
    const refused = await send({ op: "open", ...call });
    expect(refused.status).toBe(403);
    expect((await errorOf(refused)).code).toBe("BUDGET_EXCEEDED");
    expect(kept).toEqual([expect.objectContaining({ budgetHeld: true })]);
  });

  test("an account's refusal is kept on its session, and stands when keeping it fails", async () => {
    const kept: unknown[] = [];
    const refusal = async () => ({
      outcome: "budget_exceeded" as const,
      by: "account" as const,
      accountId: ACCOUNT as BudgetAccountId,
      owner: "team" as const,
    });
    const told: LogRecord[] = [];
    const { send } = authorizerWith(refusal, told, async (input) => {
      kept.push(input);
      return "recorded";
    });
    const refused = await send({ op: "open", ...call });
    expect(refused.status).toBe(403);
    expect(await errorOf(refused)).toEqual(
      authorizerError({
        code: "BUDGET_EXCEEDED",
        message:
          "The budget account this call is charged to cannot hold its reserve",
        details: { reason_code: "budget_account", budget_owner: "team" },
      }),
    );
    expect(kept).toEqual([
      {
        sessionId: call.session_id,
        attemptId: call.attempt_id,
        // The turn the call was chosen for, as the refusal's log names it.
        turnId: "3",
        owner: "team",
      },
    ]);
    const keptLine = told.find(
      (record) => record.message === "Budget account refusal kept",
    );
    expect(keptLine).toMatchObject({
      session_id: call.session_id,
      attempt_id: call.attempt_id,
    });
    expect(keptLine?.fields).toEqual({ result: "recorded" });

    const records: LogRecord[] = [];
    const failing = authorizerWith(refusal, records, async () => {
      throw new Error("database gone");
    });
    const still = await failing.send({ op: "open", ...call });
    expect(still.status).toBe(403);
    expect((await errorOf(still)).code).toBe("BUDGET_EXCEEDED");
    const notKept = records.find(
      (record) => record.message === "Budget account refusal not recorded",
    );
    expect(notKept).toMatchObject({
      session_id: call.session_id,
      attempt_id: call.attempt_id,
    });
    expect(notKept?.fields).toEqual({ error: "Error" });
  });

  test("a session's refusal is not kept as an account's", async () => {
    const kept: unknown[] = [];
    const { send } = authorizerWith(
      async () => ({
        outcome: "budget_exceeded",
        by: "session",
        accountId: null,
        owner: null,
      }),
      [],
      async (input) => {
        kept.push(input);
        return "recorded";
      },
    );
    const refused = await send({ op: "open", ...call });
    expect((await errorOf(refused)).message).toBe(
      "The session's spend with this call's reserve reaches its cost or token limit",
    );
    expect(kept).toEqual([]);
  });

  test("a session's own limit's refusal is kept on its session with the limit, the 403 as before, and stands when keeping it fails", async () => {
    const kept: unknown[] = [];
    const records: LogRecord[] = [];
    const { send } = authorizerWith(
      async () => ({
        outcome: "budget_exceeded",
        by: "session",
        limit: "unknown_price_tokens",
        accountId: null,
        owner: null,
      }),
      records,
      undefined,
      async (input) => {
        kept.push(input);
        return "recorded";
      },
    );
    const refused = await send({ op: "open", ...call });
    expect(refused.status).toBe(403);
    expect(await errorOf(refused)).toEqual(
      authorizerError({
        code: "BUDGET_EXCEEDED",
        message:
          "The call's model has no known price, or an earlier call of this session had a cost that could not be counted: a session on a connection that bills calls no model then",
        details: { reason_code: "session_limit" },
      }),
    );
    expect(kept).toEqual([
      {
        sessionId: call.session_id,
        attemptId: call.attempt_id,
        turnId: "3",
        limit: "unknown_price_tokens",
      },
    ]);
    expect(
      records.find(
        (record) =>
          record.message === "Provider exchange refused for the budget",
      )?.fields,
    ).toMatchObject({
      refused_by: "session",
      session_limit: "unknown_price_tokens",
    });

    const failed: LogRecord[] = [];
    const failing = authorizerWith(
      async () => ({
        outcome: "budget_exceeded",
        by: "session",
        accountId: null,
        owner: null,
      }),
      failed,
      undefined,
      async (input) => {
        kept.push(input);
        throw new Error("database gone");
      },
    );
    expect((await failing.send({ op: "open", ...call })).status).toBe(403);
    // A ledger that names no limit reads as the spend's.
    expect(kept[1]).toMatchObject({ limit: "spend" });
    const notRecorded = failed.find(
      (record) => record.message === "Session limit refusal not recorded",
    );
    expect(notRecorded).toMatchObject({
      session_id: call.session_id,
      attempt_id: call.attempt_id,
    });
    expect(notRecorded?.fields).toEqual({ error: "Error" });
  });

  test("a session's refusal names the session and no account", async () => {
    const records: LogRecord[] = [];
    const { send } = authorizerWith(
      async () => ({
        outcome: "budget_exceeded",
        by: "session",
        accountId: null,
        owner: null,
      }),
      records,
    );
    expect((await send({ op: "open", ...call })).status).toBe(403);
    const logged = records.find(
      (record) => record.message === "Provider exchange refused for the budget",
    );
    expect(logged?.fields).toMatchObject({
      refused_by: "session",
      budget_root_kind: "user",
    });
    expect(logged?.fields?.budget_account_id).toBeUndefined();
  });
});

test("a conversation turn's call is asked whether its proxy waits for the budget, and one told to is answered 503 with that reason", async () => {
  const asked: unknown[] = [];
  const bearer = "w".repeat(40);
  const answer = createEgressAuthorizer({
    gateway: {
      ...gateway,
      authorizeMeteredCallEgress: async (request) => {
        asked.push(request.waitsForBudget);
        return { outcome: "budget_held", permitId: "turn-1" };
      },
    },
    logger: createLogger({ sinks: [] }),
    token: bearer,
  });
  const ask = (headers: Record<string, string>) =>
    answer(
      new Request(`http://authorizer.invalid${EGRESS_AUTHORIZER_PATH}`, {
        method: "POST",
        headers: {
          ...headers,
          "content-type": "application/json",
          authorization: `Bearer ${bearer}`,
        },
        body: JSON.stringify({ token: "t".repeat(20), purpose: "provider" }),
      }),
    );
  const held = await ask({ [EGRESS_BUDGET_WAIT_HEADER]: "1" });
  expect(held.status).toBe(503);
  expect(await errorOf(held)).toMatchObject({
    retryable: true,
    details: { reason_code: "budget_held" },
  });
  await ask({});
  expect(asked).toEqual([true, false]);
});

describe("a decision the store could not give", () => {
  const unreadable = Object.assign(new Error("connect ECONNREFUSED"), {
    code: "ECONNREFUSED",
  });

  function asking(
    authorizeMeteredCallEgress: () => Promise<never>,
    deadlineMs?: number,
  ) {
    const records: LogRecord[] = [];
    const answer = createEgressAuthorizer({
      gateway: { ...gateway, authorizeMeteredCallEgress },
      storagePressure: () => ({
        pool_waiting: 4,
        pool_total: 8,
        pool_idle: 0,
        heartbeat_waiting: 2,
      }),
      logger: createLogger({
        sinks: [{ write: (record) => void records.push(record) }],
      }),
      token: AUTHORIZER_TOKEN,
      ...(deadlineMs === undefined ? {} : { deadlineMs }),
    });
    return {
      records,
      ask: () =>
        answer(
          new Request(`http://authorizer.invalid${EGRESS_AUTHORIZER_PATH}`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${AUTHORIZER_TOKEN}`,
            },
            body: JSON.stringify({ token: "weg_any", purpose: "provider" }),
          }),
        ),
    };
  }

  test("a store that cannot be read is answered 503 and retryable, never with a grant", async () => {
    const { ask, records } = asking(async () => {
      throw unreadable;
    });
    const response = await ask();
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("1");
    expect(await errorOf(response)).toEqual(
      authorizerError({
        code: "BACKEND_UNAVAILABLE",
        message: "Authorization unavailable",
        retryable: true,
      }),
    );
    expect(records.map((record) => record.message)).toEqual([
      "Egress authorization undecided: storage unavailable",
    ]);
    expect(records[0]?.fields).toEqual({
      purpose: "provider",
      cause: "connection_lost",
      sqlstate: null,
      line_rank: "finishing",
      pool_waiting: 4,
      pool_total: 8,
      pool_idle: 0,
      heartbeat_waiting: 2,
    });
  });

  test("the undecided line names the cause and the counts, never the error's text", async () => {
    const leak = "leak-marker-e5k9";
    const { ask, records } = asking(async () => {
      throw new Error(`Failed query: select $1 params: ${leak}`, {
        cause: new Error(`timeout exceeded when trying to connect ${leak}`),
      });
    });
    expect((await ask()).status).toBe(503);
    expect(records[0]?.fields).toEqual({
      purpose: "provider",
      cause: "pool_wait",
      sqlstate: null,
      line_rank: "finishing",
      pool_waiting: 4,
      pool_total: 8,
      pool_idle: 0,
      heartbeat_waiting: 2,
    });
    expect(JSON.stringify(records)).not.toContain(leak);
  });

  test("a decision past its deadline is retryable the same way", async () => {
    const { ask } = asking(() => new Promise<never>(() => {}), 10);
    const response = await ask();
    expect(response.status).toBe(503);
    expect(await errorOf(response)).toEqual(
      authorizerError({
        code: "BACKEND_UNAVAILABLE",
        message: "Authorization timed out",
        retryable: true,
      }),
    );
  });

  test("a retryable refusal that names its reason is undecided too, and one that is not stays a refusal", async () => {
    const unknown = asking(async () => {
      throw new WorkerGatewayError(
        503,
        "BACKEND_UNAVAILABLE",
        "The installation's own addresses could not be told",
        undefined,
        "private_deny_unavailable",
      );
    });
    const held = await unknown.ask();
    expect(held.status).toBe(503);
    expect(held.headers.get("retry-after")).toBe("1");
    expect(await errorOf(held)).toEqual(
      authorizerError({
        code: "BACKEND_UNAVAILABLE",
        message: "The installation's own addresses could not be told",
        retryable: true,
        details: { reason_code: "private_deny_unavailable" },
      }),
    );
    expect(unknown.records.map((record) => record.message)).toEqual([
      "Egress authorization refused",
    ]);
    const outdated = asking(async () => {
      throw new WorkerGatewayError(
        403,
        "FORBIDDEN",
        "The egress proxy is older than this connection needs",
        undefined,
        "egress_proxy_outdated",
      );
    });
    const refused = await outdated.ask();
    expect(refused.status).toBe(403);
    expect(refused.headers.get("retry-after")).toBeNull();
    expect(await errorOf(refused)).toEqual(
      authorizerError({
        code: "FORBIDDEN",
        message: "The egress proxy is older than this connection needs",
        details: { reason_code: "egress_proxy_outdated" },
      }),
    );
  });

  test("any other failure is a 503 that says no retry, which a proxy reads as the authorizer down", async () => {
    const { ask, records } = asking(async () => {
      throw new Error("a bug, not an outage");
    });
    const response = await ask();
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBeNull();
    expect(await errorOf(response)).toEqual(
      authorizerError({
        code: "BACKEND_UNAVAILABLE",
        message: "Authorization unavailable",
        retryable: false,
      }),
    );
    expect(records.map((record) => record.message)).toEqual([
      "Egress authorization failed",
    ]);
  });

  test("an MCP route the gateway does not serve and a judge out of reach answer the same whichever retry flag they carry", async () => {
    const bearer = "authorizer-bearer-for-unserved-routes";
    const routes = [
      {
        method: "authorizeMcpEgress",
        message: "This gateway does not serve the MCP route",
        body: {
          purpose: "mcp",
          server: "fake",
          rpc: { method: "tools/call", tool: "whoami" },
        },
      },
      {
        method: "authorizeJudgmentEgress",
        message: "No judge is reachable for this workspace",
        body: { purpose: "judgment" },
      },
    ] as const;
    for (const { method, message, body } of routes) {
      const answers: unknown[] = [];
      // The first is worth a retry by the table, the second is not.
      for (const retryCase of [undefined, "egress_decided"] as const) {
        const answer = createEgressAuthorizer({
          gateway: {
            ...gateway,
            [method]: async () => {
              throw new WorkerGatewayError(
                503,
                "BACKEND_UNAVAILABLE",
                message,
                undefined,
                undefined,
                undefined,
                undefined,
                retryCase,
              );
            },
          },
          logger: createLogger({ sinks: [] }),
          token: bearer,
        });
        const response = await answer(
          new Request(`http://authorizer.invalid${EGRESS_AUTHORIZER_PATH}`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${bearer}`,
            },
            body: JSON.stringify({ token: "egress-call", ...body }),
          }),
        );
        expect(response.status).toBe(503);
        expect(response.headers.get("retry-after")).toBeNull();
        answers.push(await errorOf(response));
      }
      // Only the request id, made for each answer, tells the two apart.
      const answer = authorizerError({ code: "BACKEND_UNAVAILABLE", message });
      expect(answers).toEqual([answer, answer]);
    }
  });

  test("a 503 the gateway names a reason for and no retry says retryable false outright, so a proxy reads it as no outage", async () => {
    const secret = "authorizer-secret-unanswerable";
    const answer = createEgressAuthorizer({
      gateway: {
        ...gateway,
        authorizeJudgmentEgress: async () => {
          throw new WorkerGatewayError(
            503,
            "BACKEND_UNAVAILABLE",
            "No judge is reachable for this workspace",
            undefined,
            "judge_unavailable",
          );
        },
      },
      logger: createLogger({ sinks: [] }),
      token: secret,
    });
    const response = await answer(
      new Request(`http://authorizer.invalid${EGRESS_AUTHORIZER_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${secret}`,
        },
        body: JSON.stringify({ token: "egress-token", purpose: "judgment" }),
      }),
    );
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBeNull();
    expect(await errorOf(response)).toEqual(
      authorizerError({
        code: "BACKEND_UNAVAILABLE",
        message: "No judge is reachable for this workspace",
        retryable: false,
        details: { reason_code: "judge_unavailable" },
      }),
    );
  });

  test("a refusal stays a refusal", async () => {
    const response = await ask({ token: "weg_unknown", purpose: "provider" });
    expect(response.status).toBe(401);
    expect((await errorOf(response)).retryable).toBe(false);
  });

  test("the listener's own refusals and an undecided answer come in the /v1 shape and log no line of their own", async () => {
    const records: LogRecord[] = [];
    const answer = createEgressAuthorizer({
      gateway,
      privateDeny: async () => null,
      logger: createLogger({
        sinks: [{ write: (record) => void records.push(record) }],
      }),
      token: AUTHORIZER_TOKEN,
    });
    const post = (path: string, authorization: string) =>
      answer(
        new Request(`http://authorizer.invalid${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization },
          body: "{}",
        }),
      );
    const bearer = `Bearer ${AUTHORIZER_TOKEN}`;
    const unknown = await post("/elsewhere", bearer);
    expect(unknown.status).toBe(404);
    expect(await errorOf(unknown)).toEqual(
      authorizerError({ code: "NOT_FOUND", message: "Not found" }),
    );
    const unsigned = await post(EGRESS_AUTHORIZER_PATH, "Bearer other");
    expect(unsigned.status).toBe(401);
    expect(await errorOf(unsigned)).toEqual(
      authorizerError({
        code: "UNAUTHORIZED",
        message: "Egress authorizer token required",
        details: { reason_code: "proxy_token_refused" },
      }),
    );
    const malformed = await post(EGRESS_AUTHORIZER_PATH, bearer);
    expect(malformed.status).toBe(400);
    expect(await errorOf(malformed)).toEqual(
      authorizerError({
        code: "BAD_REQUEST",
        message:
          "Expected {token, purpose} and, for the object store, {request}",
      }),
    );
    const untold = await post(EGRESS_PRIVATE_DENY_PATH, bearer);
    expect(untold.status).toBe(503);
    expect(untold.headers.get("retry-after")).toBe("1");
    expect(await errorOf(untold)).toEqual(
      authorizerError({
        code: "BACKEND_UNAVAILABLE",
        message:
          "The installation's own addresses could not be told; try again",
        retryable: true,
        details: { reason_code: "private_deny_unavailable" },
      }),
    );
    expect(records).toEqual([]);
  });
});

describe("egress authorizer: the private mark's feature", () => {
  const shared = "p".repeat(40);
  function recording() {
    const asked: Array<{ route: string; reads: unknown; deny?: boolean }> = [];
    const refuse = async () => {
      throw new Error("not this route");
    };
    const handle = createEgressAuthorizer({
      gateway: {
        authorizeEgress: (async (request: {
          registeredPrivateUpstream?: boolean;
          registeredPublicDeny?: boolean;
        }) => {
          asked.push({
            route: "provider",
            reads: request.registeredPrivateUpstream,
            ...(request.registeredPublicDeny ? { deny: true } : {}),
          });
          return {
            session_id: "s",
            attempt_id: "a",
            upstream: { url: "u", headers: [] },
          };
        }) as never,
        authorizeObjectAccess: refuse,
        // A conversation call's token is asked first, and is not one here.
        authorizeMeteredCallEgress: (async (request: {
          registeredPrivateUpstream?: boolean;
          registeredPublicDeny?: boolean;
        }) => {
          asked.push({
            route: "conversation_call",
            reads: request.registeredPrivateUpstream,
            ...(request.registeredPublicDeny ? { deny: true } : {}),
          });
          return null;
        }) as never,
        recordMeteredCallUsage: refuse,
        authorizePackagesEgress: refuse,
        recordProviderUsage: refuse,
        authorizeJudgmentEgress: (async (request: {
          registeredPrivateUpstream?: boolean;
          registeredPublicDeny?: boolean;
        }) => {
          asked.push({
            route: "judgment",
            reads: request.registeredPrivateUpstream,
            ...(request.registeredPublicDeny ? { deny: true } : {}),
          });
          return { judgment_id: "j", upstream: { url: "u", headers: [] } };
        }) as never,
        recordJudgmentUsage: refuse,
        authorizeMcpEgress: refuse as never,
      },
      logger: createLogger({ sinks: [] }),
      token: shared,
    });
    const send = (purpose: "provider" | "judgment", features?: string) =>
      handle(
        new Request(`http://authorizer.invalid${EGRESS_AUTHORIZER_PATH}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${shared}`,
            ...(features === undefined
              ? {}
              : { [EGRESS_FEATURES_HEADER]: features }),
          },
          body: JSON.stringify({ token: "t".repeat(20), purpose }),
        }),
      );
    return { asked, send };
  }

  test("a provider, conversation call or judgment authorize says whether the proxy reads the private mark", async () => {
    const { asked, send } = recording();
    const said: Array<[string | undefined, boolean]> = [
      ["registered-upstream,registered-private-upstream", true],
      [" later-feature ,  registered-private-upstream ", true],
      // A proxy with the public mark alone, one from before any mark, and
      // a feature that only starts the same way.
      ["registered-upstream", false],
      [undefined, false],
      ["registered-private-upstream-v2", false],
    ];
    for (const purpose of ["provider", "judgment"] as const) {
      for (const [features, reads] of said) {
        asked.length = 0;
        expect((await send(purpose, features)).status).toBe(200);
        expect(asked).toEqual(
          purpose === "provider"
            ? [
                { route: "conversation_call", reads },
                { route: purpose, reads },
              ]
            : [{ route: purpose, reads }],
        );
      }
    }
  });

  test("a provider, conversation call or judgment authorize says whether the proxy reads a deny list on a public grant", async () => {
    const { asked, send } = recording();
    const features =
      "registered-upstream,registered-private-upstream,registered-public-deny";
    for (const purpose of ["provider", "judgment"] as const) {
      asked.length = 0;
      expect((await send(purpose, features)).status).toBe(200);
      expect(asked).toEqual(
        purpose === "provider"
          ? [
              { route: "conversation_call", reads: true, deny: true },
              { route: purpose, reads: true, deny: true },
            ]
          : [{ route: purpose, reads: true, deny: true }],
      );
    }
  });
});

describe("egress authorizer: the installation's hosts told again at a connection", () => {
  const BEARER = "q".repeat(40);
  const PRIVATE = {
    url: "http://llm.corp:4000",
    headers: [],
    allow: "private",
    deny: ["postgres"],
  };
  function telling(
    privateDeny: (() => Promise<readonly string[] | null>) | undefined,
    upstream: Record<string, unknown> = PRIVATE,
  ) {
    const refuse = async () => {
      throw new Error("not this route");
    };
    const handle = createEgressAuthorizer({
      gateway: {
        authorizeEgress: (async () => ({
          session_id: "s",
          attempt_id: "a",
          upstream,
        })) as never,
        // A conversation call's token is asked first, and is not one here.
        authorizeMeteredCallEgress: (async () => null) as never,
        authorizeObjectAccess: refuse,
        recordMeteredCallUsage: refuse,
        authorizePackagesEgress: refuse,
        recordProviderUsage: refuse,
        authorizeJudgmentEgress: refuse as never,
        recordJudgmentUsage: refuse,
        authorizeMcpEgress: refuse as never,
      },
      logger: createLogger({ sinks: [] }),
      token: BEARER,
      ...(privateDeny === undefined ? {} : { privateDeny }),
    });
    const post = (path: string, body: unknown, bearer: string | null) =>
      handle(
        new Request(`http://authorizer.invalid${path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(bearer === null ? {} : { authorization: `Bearer ${bearer}` }),
          },
          body: JSON.stringify(body),
        }),
      );
    return {
      hosts: (bearer: string | null = BEARER) =>
        post(EGRESS_PRIVATE_DENY_PATH, {}, bearer),
      grant: async () =>
        (await (
          await post(
            EGRESS_AUTHORIZER_PATH,
            { token: "t".repeat(20), purpose: "provider" },
            BEARER,
          )
        ).json()) as { upstream: Record<string, unknown> },
    };
  }

  test("tells them as they are at each question, with no token of a call, to the proxy's bearer alone", async () => {
    let now = ["api", "172.30.0.5"];
    let asked = 0;
    const { hosts } = telling(async () => {
      asked += 1;
      return now;
    });
    const first = await hosts();
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ deny: ["api", "172.30.0.5"] });
    // A component came back at a new address since.
    now = ["api", "172.30.0.5", "172.30.0.13"];
    expect(await (await hosts()).json()).toEqual({
      deny: ["api", "172.30.0.5", "172.30.0.13"],
    });
    expect(asked).toBe(2);
    for (const bearer of [null, "w".repeat(40)]) {
      expect((await hosts(bearer)).status).toBe(401);
    }
    expect(asked).toBe(2);
  });

  test("while they cannot be told, or name none, there is no list to go by: undecided, and named", async () => {
    for (const untold of [
      async () => null,
      async () => [],
      async () => {
        throw new Error("the database is away");
      },
    ]) {
      const response = await telling(untold).hosts();
      expect(response.status).toBe(503);
      expect(await response.json()).not.toHaveProperty("deny");
    }
    const response = await telling(async () => null).hosts();
    expect(await errorOf(response)).toMatchObject({
      retryable: true,
      details: { reason_code: "private_deny_unavailable" },
    });
  });

  test("a private grant says they are told again when asked, and no other grant does", async () => {
    const tell = async () => ["api"];
    expect((await telling(tell).grant()).upstream).toEqual({
      ...PRIVATE,
      recheck: true,
    });
    for (const upstream of [
      { url: "https://api.example.com", headers: [] },
      { url: "https://api.example.com", headers: [], deny: ["api"] },
      { url: "https://mcp.example.com", headers: [], allow: "public_https" },
    ]) {
      expect((await telling(tell, upstream).grant()).upstream).toEqual(
        upstream,
      );
    }
  });

  test("an API with no hosts to tell answers the route 404, as an older one does, and its private grants do not say to ask", async () => {
    const older = telling(undefined);
    expect((await older.hosts()).status).toBe(404);
    expect((await older.grant()).upstream).toEqual(PRIVATE);
  });
});

describe("throttleSecondsOf", () => {
  const seconds = (headers: Record<string, string>) =>
    throttleSecondsOf(new Headers(headers));

  test("a busy answer waits the seconds it asked for, from the second in a row no less than 10; one that asked none waits 10 s doubled with each in a row, up to 300", () => {
    for (const [name, headers, wait] of [
      ["429 7s", { status: "429", ra: "7" }, 7],
      ["429 7s second", { status: "429", ra: "7", again: "2" }, 10],
      ["429 30s second", { status: "429", ra: "30", again: "2" }, 30],
      ["429 none", { status: "429" }, 10],
      ["429 date", { status: "429", ra: "Wed, 21 Oct 2026 07:28:00 GMT" }, 10],
      ["429 1.5", { status: "429", ra: "1.5" }, 10],
      ["429 7 digits", { status: "429", ra: "1234567" }, 10],
      ["529 none", { status: "529" }, 10],
      ["529 first", { status: "529", again: "1" }, 10],
      ["529 second", { status: "529", again: "2" }, 20],
      ["529 third", { status: "529", again: "3" }, 40],
      ["529 ninth", { status: "529", again: "9" }, 300],
      ["529 4s", { status: "529", ra: "4" }, 4],
      ["503 4s", { status: "503", ra: "4" }, 4],
      ["503 overloaded", { status: "503", type: "overloaded_error" }, 10],
      [
        "503 rate limit second",
        { status: "503", type: "rate_limit_error", again: "2" },
        20,
      ],
    ] as const) {
      expect([
        name,
        seconds({
          "x-werft-provider-status": headers.status,
          ...("ra" in headers
            ? { "x-werft-provider-retry-after": headers.ra }
            : {}),
          ...("again" in headers
            ? { "x-werft-provider-asked-again": headers.again }
            : {}),
          ...("type" in headers
            ? { "x-werft-provider-error-type": headers.type }
            : {}),
        }),
      ]).toEqual([name, wait]);
    }
  });

  test("a failure waits nothing: no status, another status, or a 503 that says nothing of its load", () => {
    for (const [name, headers] of [
      ["none", {}],
      ["200", { "x-werft-provider-status": "200" }],
      [
        "500 7s",
        {
          "x-werft-provider-status": "500",
          "x-werft-provider-retry-after": "7",
        },
      ],
      ["503", { "x-werft-provider-status": "503" }],
      [
        "503 api_error",
        {
          "x-werft-provider-status": "503",
          "x-werft-provider-error-type": "api_error",
        },
      ],
      [
        "502 overloaded",
        {
          "x-werft-provider-status": "502",
          "x-werft-provider-error-type": "overloaded_error",
        },
      ],
    ] as const) {
      expect([name, seconds(headers)]).toEqual([name, null]);
    }
  });
});

describe("egress authorizer: a public registry's access log row", () => {
  const rows = () =>
    db
      .select({
        attemptId: schema.egressAccesses.attemptId,
        turnId: schema.egressAccesses.turnId,
        route: schema.egressAccesses.route,
        routeRef: schema.egressAccesses.routeRef,
        host: schema.egressAccesses.host,
        port: schema.egressAccesses.port,
        network: schema.egressAccesses.network,
      })
      .from(schema.egressAccesses)
      .orderBy(sql`${schema.egressAccesses.turnId} NULLS LAST`);

  test("is in the database before the grant is answered: no turn's outside one, the running turn's in it, once for a regrant", async () => {
    const claim = await claimed(db, gateway);
    const token = claim.packages?.access.token ?? "";
    const row = {
      attemptId: claim.attempt_id,
      route: "packages",
      routeRef: "npm",
      host: "registry.npmjs.org",
      port: 443,
      network: "public",
    } as const;
    expect(
      (await ask({ token, purpose: "packages", registry: "npm" })).status,
    ).toBe(200);
    expect(await rows()).toEqual([{ ...row, turnId: null }]);
    const [running] = await db
      .execute<{ id: string }>(sql`
      INSERT INTO turns (session_id, sequence, message, status, attempt_id)
      VALUES (${claim.session_id}::uuid, 2, 'next', 'running',
        ${claim.attempt_id})
      RETURNING id::text AS id`)
      .then((result) => result.rows);
    const turnId = Number(running?.id);
    const path = "/left-pad/-/left-pad-1.3.0.tgz?token=secret-query";
    for (const regrant of [{}, { regrant: true }]) {
      const response = await ask({
        token,
        purpose: "packages",
        registry: "npm",
        path,
        ...regrant,
      });
      expect(response.status).toBe(200);
    }
    expect(await rows()).toEqual([
      { ...row, turnId },
      { ...row, turnId: null },
    ]);
    expect(
      JSON.stringify(await db.select().from(schema.egressAccesses)),
    ).not.toContain("left-pad");
  });

  test("a row that cannot be written is a 503 with no grant in it", async () => {
    const claim = await claimed(db, gateway);
    recordAccess = async () => {
      throw new Error("the access log could not be written");
    };
    const response = await ask({
      token: claim.packages?.access.token ?? "",
      purpose: "packages",
      registry: "npm",
    });
    expect(response.status).toBe(503);
    const body = await response.text();
    expect(JSON.parse(body)).toMatchObject({
      error: {
        code: "BACKEND_UNAVAILABLE",
        message: "Authorization unavailable",
      },
    });
    expect(body).not.toContain("registry.npmjs.org");
    expect(await rows()).toEqual([]);
  });
});
