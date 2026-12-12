import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import * as schema from "@werft-ai/db";
import {
  createPostgresSessionUnitOfWork,
  createPostgresWorkerUnitOfWork,
} from "@werft-ai/db";
import { launchSession } from "@werft-ai/db/testing/launches";
import { createLogger } from "@werft-ai/observability";
import { createWorkerGateway } from "@werft-ai/platform";
import { acceptAllCheckpoints } from "@werft-ai/platform/testing/checkpoints";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { releaseOnConnection, TEST_OWNER } from "../../testing/releases.ts";
import {
  createEgressAuthorizer,
  EGRESS_AUTHORIZER_PATH,
  EGRESS_USAGE_PATH,
} from "./egress-authorizer.ts";

// Every provider call a session makes is a Messages call, on Anthropic's own
// connection or on a GPT model a LiteLLM connection serves. The authorizer
// takes no provider path at all, so the Responses API has no route.
const AUTHORIZER_BEARER = "authorizer-bearer-for-provider-route-tests";
const CLAUDE_KEY = "sk-claude-key-kept-from-the-worker";
const LITELLM_KEY = "sk-litellm-key-kept-from-the-worker";
const GPT = "gpt-5.5";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let authorize: (request: Request) => Promise<Response>;
let gateway: ReturnType<typeof createWorkerGateway>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = createWorkerGateway({
    work: createPostgresWorkerUnitOfWork(db),
    catalog: {
      connections: {
        claude: {
          provider: {
            kind: "anthropic",
            endpoint: "https://api.anthropic.invalid",
            auth: {
              kind: "api_key",
              value: CLAUDE_KEY,
              ref: { stored: "connection:claude" },
            },
          },
          models: ["claude-sonnet-5"],
        },
        gpt: {
          provider: {
            kind: "litellm",
            endpoint: "https://litellm.invalid",
            auth: {
              kind: "api_key",
              value: LITELLM_KEY,
              ref: { stored: "connection:gpt" },
            },
          },
          models: [GPT],
        },
      },
      repositories: {
        "sample-app": {
          url: "https://git.invalid/agent/app.git",
          branch: "main",
          auth: { kind: "github_app", registered: true },
        },
      },
    },
    checkpoints: acceptAllCheckpoints,
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 60_000,
    },
  });
  authorize = createEgressAuthorizer({
    gateway,
    logger: createLogger({ sinks: [] }),
    token: AUTHORIZER_BEARER,
  });
});

afterEach(async () => {
  await client.close();
});

async function claimed(connectionId: "claude" | "gpt") {
  const model = connectionId === "claude" ? "claude-sonnet-5" : GPT;
  const releaseId = await releaseOnConnection(db, {
    model,
    connection:
      connectionId === "claude"
        ? {
            id: "claude",
            kind: "anthropic",
            endpoint: "https://api.anthropic.invalid",
            billing: "per_token",
          }
        : {
            id: "gpt",
            kind: "litellm",
            endpoint: "https://litellm.invalid",
            billing: "per_token",
          },
  });
  const accepted = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    limits: { queuedInputLimitPerSession: 1_000, storageLimitBytes: 1e15 },
    principal: { ownerId: TEST_OWNER },
    idempotencyKey: crypto.randomUUID(),
    payloadHash: "hash",
    agentReleaseId: releaseId,
    model,
    repository: {
      id: "sample-app",
      url: "https://git.invalid/agent/app.git",
      branch: "main",
    },
    message: "hello",
  });
  if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
  const launch = await launchSession(db, {
    sessionId: accepted.response.session_id,
  });
  return await gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
    },
  );
}

function ask(body: unknown, path = EGRESS_AUTHORIZER_PATH) {
  return authorize(
    new Request(`http://authorizer.invalid${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${AUTHORIZER_BEARER}`,
      },
      body: JSON.stringify(body),
    }),
  );
}

type Claim = Awaited<ReturnType<typeof claimed>>;
const tokenOf = (claim: Claim) => claim.runtime_config.provider.auth.token;

describe("the provider route", () => {
  test("a LiteLLM session on a GPT model is granted its Messages upstream, and its usage is priced by the model's name", async () => {
    const claim = await claimed("gpt");
    expect(claim.runtime_config.provider.kind).toBe("litellm");
    const granted = await ask({ token: tokenOf(claim), purpose: "provider" });
    expect(granted.status).toBe(200);
    expect(await granted.json()).toEqual({
      session_id: claim.session_id,
      attempt_id: claim.attempt_id,
      upstream: {
        url: "https://litellm.invalid",
        headers: [["x-api-key", LITELLM_KEY]],
      },
    });

    const reported = await ask(
      {
        exchange_id: crypto.randomUUID(),
        session_id: claim.session_id,
        attempt_id: claim.attempt_id,
        usage: {
          model: "gpt-5.5-2026-04-23",
          input_tokens: 1_000,
          output_tokens: 100_000,
          cache_creation_input_tokens: 0,
          cache_creation_1h_input_tokens: 0,
          cache_read_input_tokens: 2_000,
          speed: "standard",
          estimated: false,
        },
      },
      EGRESS_USAGE_PATH,
    );
    expect(reported.status).toBe(200);
    // 1000 x $5 + 2000 x $0.50 + 100000 x $30, per million.
    expect(await reported.json()).toEqual({
      cost_usd: 3.006,
      priced_by: "table",
    });
  });

  test("a Claude session is granted its Messages upstream with its key", async () => {
    const claim = await claimed("claude");
    const granted = await ask({ token: tokenOf(claim), purpose: "provider" });
    expect(granted.status).toBe(200);
    expect(await granted.json()).toMatchObject({
      upstream: {
        url: "https://api.anthropic.invalid",
        headers: [["x-api-key", CLAUDE_KEY]],
      },
    });
  });

  test("/v1/responses, or any other named path, is refused for every session with no key in the answer", async () => {
    for (const connectionId of ["claude", "gpt"] as const) {
      const claim = await claimed(connectionId);
      for (const path of ["/v1/responses", "/v1/messages"]) {
        const refused = await ask({
          token: tokenOf(claim),
          purpose: "provider",
          path,
        });
        expect(refused.status).toBe(400);
        const body = await refused.text();
        expect(body).not.toContain(CLAUDE_KEY);
        expect(body).not.toContain(LITELLM_KEY);
      }
    }
  });
});
