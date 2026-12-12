import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import * as schema from "@werft-ai/db";
import { createPostgresWorkerUnitOfWork } from "@werft-ai/db";
import { createLogger } from "@werft-ai/observability";
import { createWorkerGateway, hashJudgmentToken } from "@werft-ai/platform";
import { acceptAllCheckpoints } from "@werft-ai/platform/testing/checkpoints";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createEgressAuthorizer,
  EGRESS_EXCHANGES_PATH,
} from "../api/egress/egress-authorizer.ts";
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

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: ReturnType<typeof createWorkerGateway>;
let authorize: (request: Request) => Promise<Response>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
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
    ...wireEgressLedgers({
      db,
      logger,
      sessionBudget: async () => ({ costUsd: 25, tokens: null }),
    }),
    token: bearer,
  });
});

afterEach(async () => {
  await client.close();
});

function open(body: Record<string, unknown>) {
  return authorize(
    new Request(`http://authorizer.invalid${EGRESS_EXCHANGES_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${bearer}`,
      },
      body: JSON.stringify({ op: "open", ...body }),
    }),
  );
}

describe("the egress ledgers the API server wires", () => {
  test("a judgment's open reaches the judgment ledger and makes its row", async () => {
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
});
