import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  apiErrorResponseSchema,
  appendEventsResponseSchema,
  type BootstrapClaimResponse,
  bootstrapClaimResponseSchema,
  checkpointRequestResponseSchema,
  finalizeResponseSchema,
  heartbeatResponseSchema,
  INT4_MAX,
  nextInputResponseSchema,
  REQUEST_BODY_MAX_BYTES,
  releaseResponseSchema,
  restorePlanResponseSchema,
  type SessionExtension,
  WAITS_FOR_SESSION_REASON,
  WORKER_PROTOCOL_ROUTES,
} from "@werft-ai/contracts";
import {
  createPostgresSessionUnitOfWork,
  createPostgresWorkerPendingStore,
  createPostgresWorkerUnitOfWork,
  events,
  pendingRequests,
  sessions,
  turns,
  workerLaunches,
} from "@werft-ai/db";
import {
  ConnectionLineStalledError,
  RequestDeadlineExceededError,
} from "@werft-ai/db/pool";
import * as schema from "@werft-ai/db/schema";
import {
  insertUnreservedLaunch,
  launchSession,
} from "@werft-ai/db/testing/launches";
import { TEST_MODEL } from "@werft-ai/db/testing/spec-pins";
import {
  formatTraceparent,
  MemoryLogSink,
  PARAMS_WITHHELD,
  StructuredLogger,
  turnTraceId,
} from "@werft-ai/observability";
import { createOtelTracer } from "@werft-ai/observability/otel";
import {
  createWorkerGateway,
  type GitHubGate,
  WARM_BOOT_GENERATION,
  type WorkerGateway,
  WorkerGatewayError,
} from "@werft-ai/platform";
import { acceptAllCheckpoints } from "@werft-ai/platform/testing/checkpoints";
import { REDACTED } from "@werft-ai/system";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, count, DrizzleQueryError, eq, isNotNull, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { testCatalog } from "../../../testing/catalog.ts";
import { releaseIn, TEST_OWNER } from "../../../testing/releases.ts";
import { createApiApp } from "../../app.ts";
import { RequestTracing } from "../../request-tracing.ts";
import { registerWorkerRoutes } from "./worker.ts";

// Every call in a test that expects success has to land inside one lease on
// a loaded runner; only the expiry test waits it out.
const LEASE_TTL_MS = 2_000;

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let app: ReturnType<typeof createApiApp>;
let gateway: ReturnType<typeof createWorkerGateway>;
let clock: Date;
const archives = new Map<string, Uint8Array>();

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  clock = new Date("2026-09-22T00:00:00.000Z");
  archives.clear();
  gateway = createWorkerGateway({
    work: createPostgresWorkerUnitOfWork(db),
    extensions: {
      archive: async (workspaceId, digest) =>
        archives.get(`${workspaceId}/${digest}`) ?? null,
    },
    catalog: testCatalog({
      provider: {
        kind: "litellm",
        endpoint: "https://litellm.invalid",
        auth: {
          kind: "api_key",
          value: "catalog-provider-key",
          ref: { stored: "connection:test-connection" },
        },
      },
      repositories: {
        "sample-app": {
          url: "https://example.invalid/app.git",
          branch: "main",
          auth: { kind: "github_app", registered: true } as const,
        },
      },
    }),
    checkpoints: acceptAllCheckpoints,
    pending: createPostgresWorkerPendingStore(db),
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: LEASE_TTL_MS,
      now: () => clock,
      sleep: async () => {},
    },
  });
  app = createApiApp({
    registerInternalRoutes: (router) => registerWorkerRoutes(router, gateway),
  });
});

afterEach(async () => {
  await client.close();
});

async function seedSession(extensions?: SessionExtension[]) {
  const result = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    limits: { storageLimitBytes: 1e15 },
    principal: { ownerId: TEST_OWNER },
    idempotencyKey: crypto.randomUUID(),
    payloadHash: "hash",
    agentReleaseId: await releaseIn(db),
    model: TEST_MODEL,
    repository: {
      id: "sample-app",
      url: "https://example.invalid/app.git",
      branch: "main",
    },
    message: "hello worker",
    ...(extensions === undefined ? {} : { extensions }),
  });
  if (result.outcome !== "accepted") throw new Error(result.outcome);
  return result.response;
}

function post(path: string, token: string | null, body: unknown) {
  return app.request(`/internal/worker/${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function errorOf(response: Response) {
  const body = apiErrorResponseSchema.parse(await response.json());
  return { status: response.status, code: body.error.code };
}

function scope(claimed: BootstrapClaimResponse, turnId: string | null = null) {
  return {
    session_id: claimed.session_id,
    turn_id: turnId,
    attempt_id: claimed.attempt_id,
    lease_epoch: claimed.lease_epoch,
    execution_generation: claimed.execution_generation,
    auth_revision: claimed.auth_revision,
  };
}

async function claimed(sessionId: string) {
  const launch = await launchSession(db, { sessionId });
  const response = await post("bootstrap-claim", launch.nonce, {
    execution_id: launch.executionId,
    execution_generation: launch.generation,
    credential: { kind: "launch_nonce", nonce: launch.nonce },
  });
  expect(response.status).toBe(200);
  return {
    launch,
    nonce: launch.nonce,
    binding: bootstrapClaimResponseSchema.parse(await response.json()),
  };
}

describe("/internal/worker", () => {
  test("is not behind the /v1 API-key middleware: a missing or unknown token is 401 from the gateway", async () => {
    await seedSession();
    expect(await errorOf(await post("heartbeat", null, {}))).toEqual({
      status: 401,
      code: "UNAUTHORIZED",
    });
    expect(await errorOf(await post("heartbeat", "wsc_nope", {}))).toEqual({
      status: 401,
      code: "UNAUTHORIZED",
    });
    // A /v1 API key is not a worker token either.
    const v1 = await app.request("/v1/sessions", {
      headers: { authorization: "Bearer csp_whatever" },
    });
    expect(v1.status).toBe(401);
  });

  test("a session's own credential turns no MCP tool on", async () => {
    const { session_id } = await seedSession();
    const { binding } = await claimed(session_id);
    const server = crypto.randomUUID();
    for (const [method, path] of [
      ["PUT", `/v1/workspace/mcp-servers/${server}/tools`],
      [
        "PUT",
        `/v1/agents/${crypto.randomUUID()}/mcp/workspace-servers/${server}/tools`,
      ],
      ["POST", `/v1/linked-accounts/mcp-servers/${server}/tools/turn-on`],
    ] as const) {
      const response = await app.request(path, {
        method,
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${binding.session_credential}`,
        },
        body: "{}",
      });
      expect(await errorOf(response)).toEqual({
        status: 401,
        code: "UNAUTHORIZED",
      });
    }
  });

  test("serves every route of the worker protocol table", async () => {
    // The compatibility baseline is keyed by this table; a route listed but
    // not registered would answer 404 to a worker that still calls it.
    for (const path of Object.keys(WORKER_PROTOCOL_ROUTES)) {
      expect(await errorOf(await post(path.slice(1), null, {}))).toEqual({
        status: 401,
        code: "UNAUTHORIZED",
      });
    }
  });

  test("a request whose card cannot show what the call does is a 409 not to be sent again", async () => {
    const { session_id } = await seedSession();
    const { binding } = await claimed(session_id);
    const response = await post(
      "register-pending",
      binding.session_credential,
      {
        ...scope(binding, "1"),
        request_id: `req_${crypto.randomUUID()}`,
        input_hash: new Bun.CryptoHasher("sha256").digest("hex"),
        request: {
          kind: "permission",
          tool: "mcp__github__dispatch_workflow",
          input: { workflow: "ci.yml", ref: "main", inputs: { a: REDACTED } },
        },
      },
    );
    expect(response.status).toBe(409);
    expect((await response.json()).error).toMatchObject({
      code: "GITHUB_REFUSED",
      retryable: false,
      message: expect.stringContaining(": inputs holds"),
    });
    expect(await db.select().from(schema.pendingRequests)).toEqual([]);
  });

  test("a waiting next-input is told when its caller leaves, and answers nobody once the gateway stops for it", async () => {
    const told: Array<AbortSignal | undefined> = [];
    const waiting = createApiApp({
      registerInternalRoutes: (router) =>
        registerWorkerRoutes(router, {
          authenticate: async () => ({
            kind: "session",
            sessionId: crypto.randomUUID(),
            attemptId: "att_1",
            leaseEpoch: 1,
            executionGeneration: 1,
            authRevision: 0,
          }),
          async nextInput(
            _principal: unknown,
            _body: unknown,
            gone?: AbortSignal,
          ) {
            told.push(gone);
            if (gone === undefined) throw new Error("not told");
            await new Promise((resolve) =>
              gone.addEventListener("abort", resolve, { once: true }),
            );
            throw gone.reason;
          },
        } as unknown as WorkerGateway),
    });
    const caller = new AbortController();
    const answered = waiting.request("/internal/worker/next-input", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        session_id: crypto.randomUUID(),
        turn_id: null,
        attempt_id: "att_1",
        lease_epoch: 1,
        execution_generation: 1,
        auth_revision: 0,
        wait_ms: 20_000,
      }),
      signal: caller.signal,
    });
    while (told.length === 0) await Bun.sleep(1);
    expect(told[0]?.aborted).toBe(false);
    caller.abort();
    const response = await Promise.race([
      answered,
      Bun.sleep(1_000).then(() => null),
    ]);
    expect(told[0]?.aborted).toBe(true);
    // Not a 500 for a caller that is gone: an empty answer nobody reads.
    expect(response?.status).toBe(200);
    expect(await response?.text()).toBe("");
  });

  test("a next-input that fails with another error after its caller left is still an error", async () => {
    let reached = false;
    const waiting = createApiApp({
      registerInternalRoutes: (router) =>
        registerWorkerRoutes(router, {
          authenticate: async () => ({
            kind: "session",
            sessionId: crypto.randomUUID(),
            attemptId: "att_1",
            leaseEpoch: 1,
            executionGeneration: 1,
            authRevision: 0,
          }),
          async nextInput(
            _principal: unknown,
            _body: unknown,
            gone: AbortSignal,
          ) {
            reached = true;
            await new Promise((resolve) =>
              gone.addEventListener("abort", resolve, { once: true }),
            );
            throw new Error("storage failed after the caller left");
          },
        } as unknown as WorkerGateway),
    });
    const caller = new AbortController();
    const answered = waiting.request("/internal/worker/next-input", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        session_id: crypto.randomUUID(),
        turn_id: null,
        attempt_id: "att_1",
        lease_epoch: 1,
        execution_generation: 1,
        auth_revision: 0,
        wait_ms: 20_000,
      }),
      signal: caller.signal,
    });
    while (!reached) await Bun.sleep(1);
    caller.abort();
    const response = await Promise.race([
      answered,
      Bun.sleep(1_000).then(() => null),
    ]);
    expect(response?.status).toBe(500);
  });

  test("a token the database cannot be asked about yet is a retryable 503, never 401", async () => {
    // What an API that restarted ahead of its database meets: PostgreSQL
    // answering that it is still starting up.
    const work = createPostgresWorkerUnitOfWork(db);
    const starting = createApiApp({
      registerInternalRoutes: (router) =>
        registerWorkerRoutes(
          router,
          createWorkerGateway({
            work: {
              ...work,
              resolveCredential: async () => {
                throw Object.assign(
                  new Error("the database system is starting up"),
                  { code: "57P03" },
                );
              },
            },
            catalog: { connections: {}, repositories: {} },
            checkpoints: acceptAllCheckpoints,
            options: {
              sessionBudget: { costUsd: 1_000, tokens: null },
              leaseTtlMs: LEASE_TTL_MS,
            },
          }),
        ),
    });
    const response = await starting.request("/internal/worker/heartbeat", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer wsc_valid",
      },
      body: "{}",
    });

    expect(response.status).toBe(503);
    expect(
      apiErrorResponseSchema.parse(await response.json()).error.retryable,
    ).toBe(true);
  });

  test.each([
    ["40P01", "deadlock detected"],
    ["40001", "could not serialize access due to concurrent update"],
    ["55P03", "canceling statement due to lock timeout"],
  ])(
    "a transaction rolled back with %s is a retryable 503 with Retry-After, not a lost lease",
    async (code, text) => {
      const { binding } = await claimed((await seedSession()).session_id);
      const work = createPostgresWorkerUnitOfWork(db);
      const conflicted = createApiApp({
        registerInternalRoutes: (router) =>
          registerWorkerRoutes(
            router,
            createWorkerGateway({
              work: {
                ...work,
                heartbeatAtomic: async () => {
                  throw new Error("Failed query", {
                    cause: Object.assign(new Error(text), { code }),
                  });
                },
              },
              catalog: { connections: {}, repositories: {} },
              checkpoints: acceptAllCheckpoints,
              options: {
                sessionBudget: { costUsd: 1_000, tokens: null },
                leaseTtlMs: LEASE_TTL_MS,
              },
            }),
          ),
      });
      const response = await conflicted.request("/internal/worker/heartbeat", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${binding.session_credential}`,
        },
        body: JSON.stringify({ ...scope(binding), attempt_state: "running" }),
      });

      expect(response.status).toBe(503);
      expect(response.headers.get("Retry-After")).toBe("1");
      expect(
        apiErrorResponseSchema.parse(await response.json()).error,
      ).toMatchObject({ code: "BACKEND_UNAVAILABLE", retryable: true });
    },
  );

  test("the bootstrap token can only call bootstrap-claim", async () => {
    const { launch, nonce, binding } = await claimed(
      (await seedSession()).session_id,
    );
    expect(
      await errorOf(await post("next-input", nonce, scope(binding))),
    ).toEqual({ status: 403, code: "FORBIDDEN" });
    expect(
      await errorOf(
        await post("heartbeat", nonce, {
          ...scope(binding),
          attempt_state: "running",
        }),
      ),
    ).toEqual({ status: 403, code: "FORBIDDEN" });
    // The session token, conversely, cannot re-enter bootstrap.
    expect(
      await errorOf(
        await post("bootstrap-claim", binding.session_credential, {
          execution_id: launch.executionId,
          execution_generation: launch.generation,
          credential: { kind: "launch_nonce", nonce },
        }),
      ),
    ).toEqual({ status: 403, code: "FORBIDDEN" });
  });

  test("bootstrap-claim refuses a bearer nonce other than the one it claims with", async () => {
    const first = await claimed((await seedSession()).session_id);
    expect(
      (
        await post("release", first.binding.session_credential, {
          ...scope(first.binding),
          reason: "idle_timeout",
        })
      ).status,
    ).toBe(200);
    const second = await launchSession(db, {
      sessionId: (await seedSession()).session_id,
    });
    const claim = {
      execution_id: second.executionId,
      execution_generation: second.generation,
      credential: { kind: "launch_nonce", nonce: second.nonce },
    };
    expect(
      await errorOf(await post("bootstrap-claim", first.nonce, claim)),
    ).toEqual({ status: 401, code: "UNAUTHORIZED" });
    // The refusal consumed nothing: the launch still claims with its own.
    expect((await post("bootstrap-claim", second.nonce, claim)).status).toBe(
      200,
    );
  });

  test("a session token cannot act for a binding it does not own", async () => {
    const seeded = await seedSession();
    const { binding } = await claimed(seeded.session_id);
    const forged = { ...scope(binding), attempt_id: "att_other" };
    expect(
      await errorOf(
        await post("heartbeat", binding.session_credential, {
          ...forged,
          attempt_state: "running",
        }),
      ),
    ).toEqual({ status: 403, code: "FORBIDDEN" });
    expect(
      await errorOf(
        await post("attached-environment", binding.session_credential, forged),
      ),
    ).toEqual({ status: 403, code: "FORBIDDEN" });
    expect(
      await errorOf(
        await post("private-repositories", binding.session_credential, forged),
      ),
    ).toEqual({ status: 403, code: "FORBIDDEN" });
    expect(
      await errorOf(
        await post("allow-rules", binding.session_credential, forged),
      ),
    ).toEqual({ status: 403, code: "FORBIDDEN" });
    expect(seeded.session_id).toBe(binding.session_id);
  });

  test("a session reads which of its own repositories are private, and none where GitHub is not connected", async () => {
    const { binding } = await claimed((await seedSession()).session_id);
    const ask = (at: typeof app, more: object = {}) =>
      at.request("/internal/worker/private-repositories", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${binding.session_credential}`,
        },
        body: JSON.stringify({ ...scope(binding), ...more }),
      });
    const connected = createApiApp({
      registerInternalRoutes: (router) =>
        registerWorkerRoutes(
          router,
          createWorkerGateway({
            work: createPostgresWorkerUnitOfWork(db),
            catalog: { connections: {}, repositories: {} },
            checkpoints: acceptAllCheckpoints,
            github: {
              privateRepositories: async (
                sessionId: string,
                options?: { toAttach?: boolean },
              ) => ({
                names: [`github.com/acme/${sessionId}`],
                every: options?.toAttach === true,
              }),
            } as unknown as GitHubGate,
            options: {
              sessionBudget: { costUsd: 1_000, tokens: null },
              leaseTtlMs: LEASE_TTL_MS,
              now: () => clock,
            },
          }),
        ),
    });
    const repositories = [`github.com/acme/${binding.session_id}`];
    // An older worker refuses an answer with a key it does not know.
    expect(await (await ask(connected)).json()).toEqual({ repositories });
    expect(await (await ask(app)).json()).toEqual({ repositories: [] });
    const every = { every: true };
    expect(await (await ask(connected, every)).json()).toEqual({
      repositories,
      every: true,
    });
    expect(await (await ask(app, every)).json()).toEqual({
      repositories: [],
      every: false,
    });
  });

  test("a session reads the allow rules written for it, as written, and none where nothing keeps them", async () => {
    const { binding } = await claimed((await seedSession()).session_id);
    const keeping = createWorkerGateway({
      work: createPostgresWorkerUnitOfWork(db),
      catalog: { connections: {}, repositories: {} },
      checkpoints: acceptAllCheckpoints,
      allowRules: async ({ sessionId }) => [` rule of ${sessionId}\n`],
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: LEASE_TTL_MS,
        now: () => clock,
      },
    });
    const ask = (at: typeof app) =>
      at.request("/internal/worker/allow-rules", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: ["Bearer", binding.session_credential].join(" "),
        },
        body: JSON.stringify(scope(binding)),
      });
    const connected = createApiApp({
      registerInternalRoutes: (router) => registerWorkerRoutes(router, keeping),
    });
    expect(await (await ask(connected)).json()).toEqual({
      rules: [` rule of ${binding.session_id}\n`],
    });
    expect(await (await ask(app)).json()).toEqual({ rules: [] });
  });

  test("a memory harvest is a call like any other: answered within the body limit, 413 past it", async () => {
    const seeded = await seedSession();
    const { binding } = await claimed(seeded.session_id);
    const token = binding.session_credential;
    const harvest = (bytes: number) =>
      post("memory-harvest", token, {
        ...scope(binding, "1"),
        files: [
          { path: "big.md", base_revision: null, body: "x".repeat(bytes) },
        ],
        unread: [],
      });
    // This gateway serves no memory; the body was read to say so.
    const taken = await harvest(32 * 1024);
    expect(taken.status).toBe(200);
    expect(await taken.json()).toEqual({ refused: "memory_off" });
    expect(await errorOf(await harvest(REQUEST_BODY_MAX_BYTES))).toEqual({
      status: 413,
      code: "PAYLOAD_TOO_LARGE",
    });
  });

  test("bootstrap-claim answers 404 when the partition has no waiting session", async () => {
    const launch = await insertUnreservedLaunch(db, { partition: "default" });
    const response = await post("bootstrap-claim", launch.nonce, {
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
    });
    expect(await errorOf(response)).toEqual({
      status: 404,
      code: "NOT_FOUND",
    });
    expect(response.headers.get("x-request-id")).toBeTruthy();
  });

  test("a worker started ahead of its session is told over HTTP that it waits for one", async () => {
    const launch = await insertUnreservedLaunch(db, { partition: "default" });
    await db
      .update(workerLaunches)
      .set({ generation: WARM_BOOT_GENERATION, warm: true })
      .where(eq(workerLaunches.executionId, launch.executionId));
    const response = await post("bootstrap-claim", launch.nonce, {
      execution_id: launch.executionId,
      execution_generation: WARM_BOOT_GENERATION,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
    });
    expect(response.status).toBe(404);
    // Without the reason the worker leaves at its claim timeout.
    expect(apiErrorResponseSchema.parse(await response.json())).toMatchObject({
      error: {
        retryable: true,
        details: { reason_code: WAITS_FOR_SESSION_REASON },
      },
    });
  });

  test("runs one attempt end to end over HTTP", async () => {
    const seeded = await seedSession();
    const { binding } = await claimed(seeded.session_id);
    const token = binding.session_credential;
    expect(binding.workspace.repository).toEqual({
      id: "sample-app",
      url: "https://example.invalid/app.git",
      branch: "main",
      access: { kind: "egress_token", token: expect.stringMatching(/^wer_/) },
    });
    // The provider key never crosses this route; the worker holds
    // a token only the egress proxy's authorizer can turn into it.
    expect(binding.runtime_config.provider.auth).toEqual({
      kind: "egress_token",
      token: expect.stringMatching(/^wep_/),
    });
    expect(JSON.stringify(binding)).not.toContain("catalog-provider-key");
    // The seeded session's owner rides the claim as the checkpoint principal.
    expect(binding.principal).toEqual({ owner_scope: TEST_OWNER });

    const sent = Date.now();
    const next = nextInputResponseSchema.parse(
      await (await post("next-input", token, scope(binding))).json(),
    );
    expect(next.input?.turn_id).toBe("1");
    expect(next.input?.message).toBe("hello worker");
    const [turn] = await db
      .select({ deliveryStartedAt: turns.deliveryStartedAt })
      .from(turns)
      .where(eq(turns.sessionId, seeded.session_id));
    // Stamped by the database, as the turn's created_at is, not by the API's
    // clock: the queue wait runs from one to the other.
    expect(turn?.deliveryStartedAt?.toISOString()).toBe(
      next.input?.delivery_started_at,
    );
    expect(turn?.deliveryStartedAt?.getTime()).toBeGreaterThanOrEqual(sent);

    clock = new Date(clock.getTime() + 400);
    // PGlite runs in this process, so its clock is Date.now().
    const floor = Date.now();
    const beat = heartbeatResponseSchema.parse(
      await (
        await post("heartbeat", token, {
          ...scope(binding),
          attempt_state: "running",
        })
      ).json(),
    );
    const extended = new Date(beat.lease_expires_at).getTime();
    expect(extended).toBeGreaterThanOrEqual(floor + LEASE_TTL_MS);
    expect(extended).toBeLessThanOrEqual(Date.now() + LEASE_TTL_MS);

    const batch = {
      ...scope(binding, "1"),
      batch_key: "b-1",
      events: [
        {
          event: "assistant",
          data: { type: "assistant", message: { text: "hi" } },
          source_sequence: 1,
          occurred_at: clock.toISOString(),
        },
        {
          event: "result",
          data: { type: "result", subtype: "success", session_id: "sdk-1" },
          source_sequence: 2,
          occurred_at: clock.toISOString(),
        },
      ],
    };
    const appended = appendEventsResponseSchema.parse(
      await (await post("append-events", token, batch)).json(),
    );
    expect(appended.accepted_through).toBe(2);
    const resent = await post("append-events", token, batch);
    expect(resent.status).toBe(200);
    expect(appendEventsResponseSchema.parse(await resent.json())).toEqual(
      appended,
    );
    const [stored] = await db
      .select({ n: count() })
      .from(events)
      .where(
        and(
          eq(events.sessionId, seeded.session_id),
          // The worker's own rows; the delivery's status is the server's.
          isNotNull(events.sourceSequence),
        ),
      );
    expect(stored?.n).toBe(2);

    const finalized = finalizeResponseSchema.parse(
      await (
        await post("finalize", token, {
          ...scope(binding, "1"),
          turn_id: "1",
          finalize_key: "fin-1",
          final_source_sequence: 2,
          terminal: {
            status: "completed",
            reason: null,
            result: { ok: true },
            usage: null,
          },
          checkpoint: {
            revision: 0,
            manifest_ref: "s3://b/m.json",
            manifest_sha256: "f".repeat(64),
          },
        })
      ).json(),
    );
    expect(finalized).toEqual({
      turn_id: "1",
      status: "completed",
      checkpoint_revision: 0,
    });
    const [row] = await db
      .select({
        status: sessions.status,
        checkpointRevision: sessions.checkpointRevision,
      })
      .from(sessions)
      .where(eq(sessions.id, seeded.session_id));
    expect(row).toEqual({ status: "idle", checkpointRevision: 0 });

    const released = releaseResponseSchema.parse(
      await (
        await post("release", token, {
          ...scope(binding),
          reason: "idle_timeout",
        })
      ).json(),
    );
    expect(released).toEqual({ released: true });
    // The token died with the attempt.
    expect(
      await errorOf(
        await post("heartbeat", token, {
          ...scope(binding),
          attempt_state: "running",
        }),
      ),
    ).toEqual({ status: 401, code: "UNAUTHORIZED" });
  });

  test("heartbeat after the TTL is 409 LEASE_EXPIRED", async () => {
    const { binding } = await claimed((await seedSession()).session_id);
    // The lease runs on the database clock, so only real time ends it.
    await new Promise((resolve) => setTimeout(resolve, LEASE_TTL_MS + 50));
    expect(
      await errorOf(
        await post("heartbeat", binding.session_credential, {
          ...scope(binding),
          attempt_state: "running",
        }),
      ),
    ).toEqual({ status: 409, code: "LEASE_EXPIRED" });
  });

  test("a stale epoch is 409 STALE_EPOCH", async () => {
    const { binding } = await claimed((await seedSession()).session_id);
    expect(
      await errorOf(
        await post("append-events", binding.session_credential, {
          ...scope(binding),
          lease_epoch: binding.lease_epoch - 1,
          batch_key: "b",
          events: [
            {
              event: "status",
              data: { phase: "running" },
              source_sequence: 1,
              occurred_at: clock.toISOString(),
            },
          ],
        }),
      ),
    ).toEqual({ status: 409, code: "STALE_EPOCH" });
  });

  test("a NUL anywhere a model can put one is stored as U+FFFD, and the turn goes on", async () => {
    const nul = String.fromCharCode(0);
    const mark = String.fromCharCode(0xfffd);
    const seeded = await seedSession();
    const { binding } = await claimed(seeded.session_id);
    const token = binding.session_credential;
    const next = await post("next-input", token, {
      ...scope(binding),
      wait_ms: 0,
    });
    expect(next.status).toBe(200);
    const turn = scope(binding, "1");
    const at = clock.toISOString();
    const appended = await post("append-events", token, {
      ...turn,
      batch_key: "nul",
      events: [
        {
          event: "assistant",
          data: {
            type: "assistant",
            message: { text: `said${nul}`, [`name${nul}`]: 1 },
          },
          source_sequence: 1,
          occurred_at: at,
        },
        {
          event: "tool_result",
          data: {
            tool_result: {
              tool_call_id: "tu_1",
              is_error: false,
              text: `printed${nul}`,
            },
          },
          source_sequence: 2,
          occurred_at: at,
        },
      ],
    });
    expect(appended.status).toBe(200);
    // The request row keeps what was asked: the audit's original.
    const asked = await post("register-pending", token, {
      ...turn,
      request_id: "req_nul",
      input_hash: "a".repeat(64),
      request: {
        kind: "question",
        questions: [
          {
            question_id: "q0",
            prompt: `asked${nul}`,
            options: [{ option_id: "q0o0", label: `offered${nul}` }],
            multi_select: false,
            allow_free_text: true,
          },
        ],
      },
      announce: { tool_use_id: "tu_2", tool: "AskUserQuestion" },
    });
    expect(asked.status).toBe(200);
    const finalized = await post("finalize", token, {
      ...turn,
      finalize_key: "fin-nul",
      final_source_sequence: 2,
      terminal: {
        status: "completed",
        reason: null,
        result: { text: `ended${nul}` },
        usage: null,
      },
      checkpoint: {
        revision: 0,
        manifest_ref: "s3://b/m.json",
        manifest_sha256: "f".repeat(64),
      },
    });
    expect(finalized.status).toBe(200);

    const stored = JSON.stringify([
      await db
        .select()
        .from(events)
        .where(eq(events.sessionId, seeded.session_id)),
      await db
        .select()
        .from(pendingRequests)
        .where(eq(pendingRequests.sessionId, seeded.session_id)),
      await db
        .select()
        .from(turns)
        .where(eq(turns.sessionId, seeded.session_id)),
    ]);
    for (const word of [
      "said",
      "name",
      "printed",
      "asked",
      "offered",
      "ended",
    ]) {
      expect(stored).toContain(`${word}${mark}`);
    }
    const [session] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.id, seeded.session_id));
    expect(session?.admissionState).toBe("active");
  });

  test("an unpaired surrogate a worker reports is stored as U+FFFD, and a pair as sent", async () => {
    const high = String.fromCharCode(0xd800);
    const low = String.fromCharCode(0xdfff);
    const mark = String.fromCharCode(0xfffd);
    const pair = String.fromCodePoint(0x1f600);
    const seeded = await seedSession();
    const { binding } = await claimed(seeded.session_id);
    const token = binding.session_credential;
    const next = await post("next-input", token, {
      ...scope(binding),
      wait_ms: 0,
    });
    expect(next.status).toBe(200);
    const turn = scope(binding, "1");
    const appended = await post("append-events", token, {
      ...turn,
      batch_key: "surrogate",
      events: [
        {
          event: "assistant",
          data: {
            type: "assistant",
            message: {
              text: `said${high}`,
              [`na${low}me`]: `kept ${pair}`,
            },
          },
          source_sequence: 1,
          occurred_at: clock.toISOString(),
        },
      ],
    });
    expect(appended.status).toBe(200);
    const asked = await post("register-pending", token, {
      ...turn,
      request_id: "req_surrogate",
      input_hash: "a".repeat(64),
      request: {
        kind: "question",
        questions: [
          {
            question_id: "q0",
            prompt: `${low}asked`,
            options: [{ option_id: "q0o0", label: `off${high}ered` }],
            multi_select: false,
            allow_free_text: true,
          },
        ],
      },
      announce: { tool_use_id: "tu_2", tool: "AskUserQuestion" },
    });
    expect(asked.status).toBe(200);
    const finalized = await post("finalize", token, {
      ...turn,
      finalize_key: "fin-surrogate",
      final_source_sequence: 1,
      terminal: {
        status: "completed",
        reason: null,
        result: { text: `end${low}ed ${pair}` },
        usage: null,
      },
      checkpoint: {
        revision: 0,
        manifest_ref: "s3://b/m.json",
        manifest_sha256: "f".repeat(64),
      },
    });
    expect(finalized.status).toBe(200);

    const stored = JSON.stringify([
      await db
        .select()
        .from(events)
        .where(eq(events.sessionId, seeded.session_id)),
      await db
        .select()
        .from(pendingRequests)
        .where(eq(pendingRequests.sessionId, seeded.session_id)),
      await db
        .select()
        .from(turns)
        .where(eq(turns.sessionId, seeded.session_id)),
    ]);
    for (const text of [
      `said${mark}`,
      `na${mark}me`,
      `kept ${pair}`,
      `${mark}asked`,
      `off${mark}ered`,
      `end${mark}ed ${pair}`,
    ]) {
      expect(stored).toContain(text);
    }
    const [session] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.id, seeded.session_id));
    expect(session?.admissionState).toBe("active");
  });

  test("append-events without batch_key is stored, and its resend is a replay", async () => {
    const { binding } = await claimed((await seedSession()).session_id);
    const batch = {
      ...scope(binding),
      events: [
        {
          event: "status",
          data: { phase: "running" },
          source_sequence: 1,
          occurred_at: clock.toISOString(),
        },
      ],
    };
    const first = await post(
      "append-events",
      binding.session_credential,
      batch,
    );
    expect(first.status).toBe(200);
    const appended = appendEventsResponseSchema.parse(await first.json());
    expect(appended.accepted_through).toBe(1);
    const resent = await post("append-events", binding.session_credential, {
      ...batch,
      batch_key: "a-different-key",
    });
    expect(resent.status).toBe(200);
    expect(appendEventsResponseSchema.parse(await resent.json())).toEqual(
      appended,
    );
  });

  test("rejects a malformed body with 400 before touching the gateway", async () => {
    const { binding } = await claimed((await seedSession()).session_id);
    expect(
      await errorOf(
        await post("heartbeat", binding.session_credential, {
          ...scope(binding),
          attempt_state: "running",
          extra: true,
        }),
      ),
    ).toEqual({ status: 400, code: "BAD_REQUEST" });
    // These columns are int4, so a larger number is a bad request rather
    // than a failed insert surfacing as 500.
    expect(
      await errorOf(
        await post("append-events", binding.session_credential, {
          ...scope(binding),
          turn_id: "1",
          batch_key: "b",
          events: [
            {
              event: "status",
              data: { phase: "running" },
              source_sequence: 2_147_483_648,
              occurred_at: clock.toISOString(),
            },
          ],
        }),
      ),
    ).toEqual({ status: 400, code: "BAD_REQUEST" });
    expect(
      await errorOf(
        await post("finalize", binding.session_credential, {
          ...scope(binding),
          turn_id: "1",
          finalize_key: "f",
          final_source_sequence: 0,
          terminal: {
            status: "completed",
            reason: null,
            result: null,
            usage: null,
          },
          checkpoint: {
            revision: 2_147_483_648,
            manifest_ref: "s3://bucket/m.json",
            manifest_sha256: "a".repeat(64),
          },
        }),
      ),
    ).toEqual({ status: 400, code: "BAD_REQUEST" });
  });

  test("checkpoint-request and restore-plan are fenced session-token calls answered by the checkpoint protocol", async () => {
    const { binding, nonce } = await claimed((await seedSession()).session_id);
    const token = binding.session_credential;
    const protocolCalls: unknown[] = [];
    const withProtocol = createApiApp({
      registerInternalRoutes: (router) =>
        registerWorkerRoutes(
          router,
          createWorkerGateway({
            work: createPostgresWorkerUnitOfWork(db),
            catalog: { connections: {}, repositories: {} },
            checkpoints: acceptAllCheckpoints,
            checkpointProtocol: {
              async requestCheckpoint(input) {
                protocolCalls.push(input);
                const revision = (input.pointer?.revision ?? -1) + 1;
                return {
                  status: "ready",
                  request: {
                    manifestRef: `sessions/${input.sessionId}/checkpoints/${String(revision).padStart(10, "0")}/${input.attemptId}/manifest.json`,
                    revision,
                    sessionId: input.sessionId,
                  },
                };
              },
              async getRestorePlan() {
                return { status: "none" };
              },
            },
            options: {
              sessionBudget: { costUsd: 1_000, tokens: null },
              leaseTtlMs: LEASE_TTL_MS,
              now: () => clock,
            },
          }),
        ),
    });
    const post = (path: string, token: string | null, body: unknown) =>
      withProtocol.request(`/internal/worker/${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      });
    expect(
      checkpointRequestResponseSchema.parse(
        await (
          await post("checkpoint-request", token, {
            ...scope(binding),
            preparation: { status: "ready" },
          })
        ).json(),
      ),
    ).toEqual({
      status: "ready",
      revision: 0,
      manifest_ref: `sessions/${binding.session_id}/checkpoints/0000000000/${binding.attempt_id}/manifest.json`,
      checkpoint_workspace_limit_bytes: 10_737_418_240,
      leave_out_remote: true,
      takes_cause: true,
    });
    expect(protocolCalls.at(-1)).toMatchObject({
      attemptId: binding.attempt_id,
      sessionId: binding.session_id,
      pointer: null,
    });
    expect(
      checkpointRequestResponseSchema.parse(
        await (
          await post("checkpoint-request", token, {
            ...scope(binding),
            preparation: {
              status: "rejected",
              reason: "turn_in_flight",
              detail: "input pending",
            },
          })
        ).json(),
      ),
    ).toEqual({
      status: "blocked",
      reason: "turn_in_flight",
      detail: "input pending",
    });
    expect(
      restorePlanResponseSchema.parse(
        await (
          await post("restore-plan", token, {
            ...scope(binding),
            runtime: {
              engine: "claude",
              sdk_version: "0.3.270",
              cli_version: "2.1.270",
              profile_sha256: "c".repeat(64),
            },
          })
        ).json(),
      ),
    ).toEqual({ status: "none" });
    // The bootstrap token cannot ask; a malformed preparation never reaches
    // the gateway.
    expect(
      await errorOf(
        await post("checkpoint-request", nonce, {
          ...scope(binding),
          preparation: { status: "ready" },
        }),
      ),
    ).toEqual({ status: 403, code: "FORBIDDEN" });
    expect(
      await errorOf(
        await post("checkpoint-request", token, {
          ...scope(binding),
          preparation: { status: "rejected", reason: "disk_full", detail: "x" },
        }),
      ),
    ).toEqual({ status: 400, code: "BAD_REQUEST" });
    // The heartbeat carries the transcript report through to the row.
    const beat = await post("heartbeat", token, {
      ...scope(binding),
      attempt_state: "running",
      transcript: {
        persisted_at: "2026-09-22T00:00:01.000Z",
        mirror_error: null,
      },
    });
    expect(beat.status).toBe(200);
    const [row] = await db
      .select({ persistedAt: sessions.lastTranscriptPersistedAt })
      .from(sessions)
      .where(eq(sessions.id, binding.session_id));
    expect(row?.persistedAt?.toISOString()).toBe("2026-09-22T00:00:01.000Z");
  });

  test("without an object store the checkpoint protocol is 409 CHECKPOINT_UNAVAILABLE", async () => {
    const { binding } = await claimed((await seedSession()).session_id);
    const response = await post(
      "checkpoint-request",
      binding.session_credential,
      {
        ...scope(binding),
        preparation: { status: "ready" },
      },
    );
    expect(await errorOf(response)).toEqual({
      status: 409,
      code: "CHECKPOINT_UNAVAILABLE",
    });
  });
});

describe("/internal/worker bundles", () => {
  const LINT = {
    name: "lint",
    digest: "ab".repeat(32),
    scope: "agent",
  } as const;
  const OTHER = {
    name: "docs",
    digest: "cd".repeat(32),
    scope: "workspace",
  } as const;
  const pinned = (
    ...bundles: (typeof LINT | typeof OTHER)[]
  ): SessionExtension[] =>
    bundles.map((b, i) => ({
      bundle_id: `019a0000-0000-7000-8000-0000000e000${i + 1}`,
      ...b,
    }));
  const bytes = new Uint8Array([1, 2, 3, 4]);

  function get(attemptId: string, digest: string, token: string | null) {
    return app.request(
      `/internal/worker/attempts/${attemptId}/extensions/${digest}`,
      { headers: token ? { authorization: `Bearer ${token}` } : {} },
    );
  }

  test("a session without bundles claims without the field", async () => {
    const { binding } = await claimed((await seedSession()).session_id);
    expect(Object.keys(binding.runtime_config)).not.toContain("extensions");
  });

  test("a session accepted with bundles claims them, a replayed claim names the same list, and the holder fetches the bytes", async () => {
    const seeded = await seedSession(pinned(LINT));
    const { binding, launch, nonce } = await claimed(seeded.session_id);
    expect(binding.runtime_config.extensions).toEqual([LINT]);
    const replay = await post("bootstrap-claim", nonce, {
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce },
    });
    const again = bootstrapClaimResponseSchema.parse(await replay.json());
    expect(again.runtime_config.extensions).toEqual([LINT]);
    archives.set(`${TEST_OWNER}/${LINT.digest}`, bytes);
    const served = await get(
      binding.attempt_id,
      LINT.digest,
      again.session_credential,
    );
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("application/x-tar");
    expect(served.headers.get("x-bundle-digest")).toBe(LINT.digest);
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(bytes);
  });

  test("a digest the session's row did not pin is 404, even when the workspace holds it", async () => {
    const { binding } = await claimed(
      (await seedSession(pinned(LINT))).session_id,
    );
    archives.set(`${TEST_OWNER}/${OTHER.digest}`, bytes);
    const response = await get(
      binding.attempt_id,
      OTHER.digest,
      binding.session_credential,
    );
    expect(await errorOf(response)).toEqual({ status: 404, code: "NOT_FOUND" });
  });

  test("another session's token, another attempt's path, no token and an unknown token are refused", async () => {
    const mine = await claimed((await seedSession(pinned(LINT))).session_id);
    const theirs = await claimed((await seedSession(pinned(LINT))).session_id);
    archives.set(`${TEST_OWNER}/${LINT.digest}`, bytes);
    expect(
      await errorOf(
        await get(
          mine.binding.attempt_id,
          LINT.digest,
          theirs.binding.session_credential,
        ),
      ),
    ).toEqual({ status: 403, code: "FORBIDDEN" });
    expect(
      (await errorOf(await get(mine.binding.attempt_id, LINT.digest, null)))
        .status,
    ).toBe(401);
    expect(
      (
        await errorOf(
          await get(mine.binding.attempt_id, LINT.digest, "wsc_nope"),
        )
      ).status,
    ).toBe(401);
  });

  test("a token whose lease ran out gets 409 LEASE_EXPIRED", async () => {
    const { binding } = await claimed(
      (await seedSession(pinned(LINT))).session_id,
    );
    archives.set(`${TEST_OWNER}/${LINT.digest}`, bytes);
    await new Promise((resolve) => setTimeout(resolve, LEASE_TTL_MS + 50));
    expect(
      await errorOf(
        await get(binding.attempt_id, LINT.digest, binding.session_credential),
      ),
    ).toEqual({ status: 409, code: "LEASE_EXPIRED" });
  });

  // A gateway call joins a turn trace only when its own session acts.
  test("a call joins its turn's trace only for the token's own session", async () => {
    const exported: string[] = [];
    const tracer = createOtelTracer({
      serviceName: "werft-api-test",
      sampler: { kind: "always_on", ratio: 1 },
      exporter: {
        export(batch, done) {
          for (const span of batch) exported.push(span.spanContext().traceId);
          done({ code: 0 });
        },
        shutdown: async () => {},
      },
    });
    const traced = (using: typeof tracer) =>
      createApiApp({
        tracer: using,
        registerInternalRoutes: (router) =>
          registerWorkerRoutes(router, gateway, new RequestTracing(using)),
      });
    app = traced(tracer);
    const { binding } = await claimed((await seedSession()).session_id);
    const call = (sessionId: string, traceparentOf: string) =>
      app.request("/internal/worker/next-input", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${binding.session_credential}`,
          traceparent: formatTraceparent({
            traceId: turnTraceId(traceparentOf, 1),
            spanId: "00f067aa0ba902b7",
            sampled: true,
          }),
        },
        body: JSON.stringify({
          ...scope(binding, "1"),
          session_id: sessionId,
          wait_ms: 0,
        }),
      });

    // Another session's turn trace, named in the body: no span.
    const other = crypto.randomUUID();
    await call(other, other);
    await tracer.shutdown();
    expect(exported).toEqual([]);

    // The same call for the token's own session is traced.
    const own = createOtelTracer({
      serviceName: "werft-api-test",
      sampler: { kind: "always_on", ratio: 1 },
      exporter: {
        export(batch, done) {
          for (const span of batch) exported.push(span.spanContext().traceId);
          done({ code: 0 });
        },
        shutdown: async () => {},
      },
    });
    app = traced(own);
    await call(binding.session_id, binding.session_id);
    await own.shutdown();
    expect(exported).toEqual([turnTraceId(binding.session_id, 1)]);
  });

  test("a heartbeat joins its turn's trace only once its beat is written, never on a refused token", async () => {
    const exported: string[] = [];
    const tracer = createOtelTracer({
      serviceName: "werft-api-test",
      sampler: { kind: "always_on", ratio: 1 },
      exporter: {
        export(batch, done) {
          for (const span of batch) exported.push(span.spanContext().traceId);
          done({ code: 0 });
        },
        shutdown: async () => {},
      },
    });
    app = createApiApp({
      tracer,
      registerInternalRoutes: (router) =>
        registerWorkerRoutes(router, gateway, new RequestTracing(tracer)),
    });
    const { binding } = await claimed((await seedSession()).session_id);
    const { binding: other } = await claimed((await seedSession()).session_id);
    const beat = (token: string, of: BootstrapClaimResponse) =>
      app.request("/internal/worker/heartbeat", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
          traceparent: formatTraceparent({
            traceId: turnTraceId(of.session_id, 1),
            spanId: "00f067aa0ba902b7",
            sampled: true,
          }),
        },
        body: JSON.stringify({ ...scope(of, "1"), attempt_state: "running" }),
      });

    // Another session's beat under this token, then this session's beat
    // under a revoked token: neither is written, and neither is traced.
    expect((await beat(binding.session_credential, other)).status).toBe(403);
    await db
      .update(schema.workerCredentials)
      .set({ revokedAt: new Date() })
      .where(eq(schema.workerCredentials.attemptId, other.attempt_id));
    expect((await beat(other.session_credential, other)).status).toBe(401);
    expect((await beat(binding.session_credential, binding)).status).toBe(200);
    await tracer.shutdown();
    expect(exported).toEqual([turnTraceId(binding.session_id, 1)]);
  });

  test("a heartbeat's token refusal is byte for byte the one any other call gets for that token", async () => {
    const { nonce, binding } = await claimed((await seedSession()).session_id);
    const { binding: revoked } = await claimed(
      (await seedSession()).session_id,
    );
    await db
      .update(schema.workerCredentials)
      .set({ revokedAt: new Date() })
      .where(eq(schema.workerCredentials.attemptId, revoked.attempt_id));
    // Every byte but the request's own id.
    const said = async (response: Response) => ({
      status: response.status,
      type: response.headers.get("content-type"),
      body: (await response.text()).replace(
        /"request_id":"[^"]+"/,
        '"request_id":""',
      ),
    });
    const tokens: [string, string | null, BootstrapClaimResponse][] = [
      ["no token", null, binding],
      ["an unknown token", "wsc_nope", binding],
      ["a revoked token", revoked.session_credential, revoked],
      ["the bootstrap nonce", nonce, binding],
      ["a token on another binding", binding.session_credential, revoked],
    ];
    for (const [what, token, of] of tokens) {
      const heartbeat = await said(
        await post("heartbeat", token, {
          ...scope(of),
          attempt_state: "running",
        }),
      );
      const nextInput = await said(
        await post("next-input", token, { ...scope(of), wait_ms: 0 }),
      );
      expect({ what, ...heartbeat }).toEqual({ what, ...nextInput });
      expect(heartbeat.status).not.toBe(200);
    }
  });

  test("a pending-control poll with nothing due is answered empty, and refused byte for byte as any other call for its token or body", async () => {
    const { nonce, binding } = await claimed((await seedSession()).session_id);
    const { binding: revoked } = await claimed(
      (await seedSession()).session_id,
    );
    const quiet = await post("pending-control", binding.session_credential, {
      ...scope(binding),
      answers_after: 0,
    });
    expect(quiet.status).toBe(200);
    expect(await quiet.json()).toEqual({ control: null, answers: [] });
    await db
      .update(schema.workerCredentials)
      .set({ revokedAt: new Date() })
      .where(eq(schema.workerCredentials.attemptId, revoked.attempt_id));
    const said = async (response: Response) => ({
      status: response.status,
      type: response.headers.get("content-type"),
      body: (await response.text()).replace(
        /"request_id":"[^"]+"/,
        '"request_id":""',
      ),
    });
    const tokens: [string, string | null, BootstrapClaimResponse][] = [
      ["no token", null, binding],
      ["an unknown token", "wsc_nope", binding],
      ["a revoked token", revoked.session_credential, revoked],
      ["the bootstrap nonce", nonce, binding],
      ["a token on another binding", binding.session_credential, revoked],
    ];
    for (const [what, token, of] of tokens) {
      for (const extra of [{}, { unknown_field: true }]) {
        const polled = await said(
          await post("pending-control", token, {
            ...scope(of),
            answers_after: 0,
            ...extra,
          }),
        );
        const nextInput = await said(
          await post("next-input", token, {
            ...scope(of),
            wait_ms: 0,
            ...extra,
          }),
        );
        expect({ what, extra, ...polled }).toEqual({
          what,
          extra,
          ...nextInput,
        });
        expect(polled.status).not.toBe(200);
      }
    }
    // A body that will not parse, under a token that holds, is a bad request.
    expect(
      await errorOf(
        await post("pending-control", binding.session_credential, {
          ...scope(binding),
          answers_after: 0,
          unknown_field: true,
        }),
      ),
    ).toEqual({ status: 400, code: "BAD_REQUEST" });
  });

  test("a pending-control poll whose cursor is past int4 is refused for its token first, and logs no error", async () => {
    const sink = new MemoryLogSink();
    app = createApiApp({
      logger: new StructuredLogger({ sinks: [sink] }),
      registerInternalRoutes: (router) => registerWorkerRoutes(router, gateway),
    });
    const { binding } = await claimed((await seedSession()).session_id);
    expect(
      await errorOf(
        await post("pending-control", "wsc_nope", {
          ...scope(binding),
          answers_after: INT4_MAX + 1,
        }),
      ),
    ).toEqual({ status: 401, code: "UNAUTHORIZED" });
    expect(sink.records.filter((record) => record.level === "error")).toEqual(
      [],
    );
  });

  test("a pending-control poll whose cursor is past int4 is a bad request under a token that holds, and logs no error", async () => {
    const sink = new MemoryLogSink();
    app = createApiApp({
      logger: new StructuredLogger({ sinks: [sink] }),
      registerInternalRoutes: (router) => registerWorkerRoutes(router, gateway),
    });
    const { binding } = await claimed((await seedSession()).session_id);
    expect(
      await errorOf(
        await post("pending-control", binding.session_credential, {
          ...scope(binding),
          answers_after: INT4_MAX + 1,
        }),
      ),
    ).toEqual({ status: 400, code: "BAD_REQUEST" });
    expect(sink.records.filter((record) => record.level === "error")).toEqual(
      [],
    );
  });

  test("a pending-control poll of an epoch the session moved past is a 409 STALE_EPOCH, as the fenced read gave", async () => {
    const { binding } = await claimed((await seedSession()).session_id);
    await db
      .update(sessions)
      .set({ leaseEpoch: sql`${sessions.leaseEpoch} + 1` })
      .where(eq(sessions.id, binding.session_id));
    const response = await post("pending-control", binding.session_credential, {
      ...scope(binding),
      answers_after: 0,
    });
    expect(await errorOf(response)).toEqual({
      status: 409,
      code: "STALE_EPOCH",
    });
  });

  test("a stale pending-control poll joins its turn's trace as the 409 it was answered", async () => {
    const exported: string[] = [];
    const tracer = createOtelTracer({
      serviceName: "werft-api-test",
      sampler: { kind: "always_on", ratio: 1 },
      exporter: {
        export(batch, done) {
          for (const span of batch) exported.push(span.spanContext().traceId);
          done({ code: 0 });
        },
        shutdown: async () => {},
      },
    });
    app = createApiApp({
      tracer,
      registerInternalRoutes: (router) =>
        registerWorkerRoutes(router, gateway, new RequestTracing(tracer)),
    });
    const { binding } = await claimed((await seedSession()).session_id);
    await db
      .update(sessions)
      .set({ leaseEpoch: sql`${sessions.leaseEpoch} + 1` })
      .where(eq(sessions.id, binding.session_id));
    const response = await app.request("/internal/worker/pending-control", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${binding.session_credential}`,
        traceparent: formatTraceparent({
          traceId: turnTraceId(binding.session_id, 1),
          spanId: "00f067aa0ba902b7",
          sampled: true,
        }),
      },
      body: JSON.stringify({ ...scope(binding, "1"), answers_after: 0 }),
    });
    expect(response.status).toBe(409);
    await tracer.shutdown();
    expect(exported).toEqual([turnTraceId(binding.session_id, 1)]);
  });

  test("a pending-control poll its token refuses is not traced into the turn it names", async () => {
    const exported: string[] = [];
    const tracer = createOtelTracer({
      serviceName: "werft-api-test",
      sampler: { kind: "always_on", ratio: 1 },
      exporter: {
        export(batch, done) {
          for (const span of batch) exported.push(span.spanContext().traceId);
          done({ code: 0 });
        },
        shutdown: async () => {},
      },
    });
    const refusing = {
      quietPendingControl: async () => {
        throw new WorkerGatewayError(403, "FORBIDDEN", "not this session's");
      },
    } as unknown as WorkerGateway;
    const { binding } = await claimed((await seedSession()).session_id);
    app = createApiApp({
      tracer,
      registerInternalRoutes: (router) =>
        registerWorkerRoutes(router, refusing, new RequestTracing(tracer)),
    });
    const response = await app.request("/internal/worker/pending-control", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${binding.session_credential}`,
        traceparent: formatTraceparent({
          traceId: turnTraceId(binding.session_id, 1),
          spanId: "00f067aa0ba902b7",
          sampled: true,
        }),
      },
      body: JSON.stringify({ ...scope(binding, "1"), answers_after: 0 }),
    });
    expect(response.status).toBe(403);
    await tracer.shutdown();
    expect(exported).toEqual([]);
  });
});

describe("/internal/worker over storage that fails a query", () => {
  test("answers a retryable 503 that carries none of the failed query's parameters, and logs its statement alone", async () => {
    const planted = `planted-${crypto.randomUUID()}`;
    const failing = async (): Promise<never> => {
      await db.execute(sql`select ${planted}::text, ${INT4_MAX + 1}::int4`);
      throw new Error("the query was meant to fail");
    };
    await expect(failing()).rejects.toBeInstanceOf(DrizzleQueryError);
    const sink = new MemoryLogSink();
    const failingApp = createApiApp({
      logger: new StructuredLogger({ sinks: [sink] }),
      registerInternalRoutes: (router) =>
        registerWorkerRoutes(
          router,
          createWorkerGateway({
            work: createPostgresWorkerUnitOfWork(db),
            catalog: { connections: {}, repositories: {} },
            checkpoints: acceptAllCheckpoints,
            checkpointProtocol: {
              requestCheckpoint: failing,
              getRestorePlan: failing,
              protectedCommits: failing,
            },
            options: {
              sessionBudget: failing,
              leaseTtlMs: LEASE_TTL_MS,
              now: () => clock,
            },
          }),
        ),
    });
    const send = (path: string, token: string, body: unknown) =>
      failingApp.request(`/internal/worker/${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });
    const launch = await launchSession(db, {
      sessionId: (await seedSession()).session_id,
    });
    const { binding } = await claimed((await seedSession()).session_id);
    const answers = [
      // The setting reads (unreadable) and the checkpoint reads
      // (checkpointInfrastructure) answer alike.
      await send("bootstrap-claim", launch.nonce, {
        execution_id: launch.executionId,
        execution_generation: launch.generation,
        credential: { kind: "launch_nonce", nonce: launch.nonce },
      }),
      await send(
        "protected-commits",
        binding.session_credential,
        scope(binding),
      ),
    ];
    const bodies: string[] = [];
    for (const answer of answers) {
      expect(answer.status).toBe(503);
      const body = await answer.text();
      bodies.push(body);
      expect(
        apiErrorResponseSchema.parse(JSON.parse(body)).error,
      ).toMatchObject({ code: "BACKEND_UNAVAILABLE", retryable: true });
    }
    expect(bodies.join("\n")).not.toContain(planted);
    expect(bodies.map((body) => JSON.parse(body).error.message)).toEqual([
      "The session's cost and token limits could not be read",
      "Checkpoint storage could not be read",
    ]);
    // Every line the app wrote, the request lines beside the causes.
    expect(JSON.stringify(sink.records)).not.toContain(planted);
    const causes = sink.records.filter(
      (record) => record.message === "API request answered without its cause",
    );
    expect(causes.map(({ level, error }) => ({ level, error }))).toEqual(
      Array.from({ length: 2 }, () => ({
        level: "warn",
        error: {
          kind: "DrizzleQueryError",
          message: `Failed query: select $1::text, $2::int4\nparams: ${PARAMS_WITHHELD}`,
          source_code: "22003",
          // The database's own text may quote a value, so only its name is here.
          causes: [{ kind: expect.any(String), source_code: "22003" }],
        },
      })),
    );
  });

  test("says that it is this server's own disk that is full, and counts it", async () => {
    const full = async (): Promise<never> => {
      throw Object.assign(new Error("ENOSPC: no space left on device, write"), {
        code: "ENOSPC",
      });
    };
    const sink = new MemoryLogSink();
    const fullApp = createApiApp({
      logger: new StructuredLogger({ sinks: [sink] }),
      registerInternalRoutes: (router) =>
        registerWorkerRoutes(
          router,
          createWorkerGateway({
            work: createPostgresWorkerUnitOfWork(db),
            catalog: { connections: {}, repositories: {} },
            checkpoints: acceptAllCheckpoints,
            checkpointProtocol: {
              requestCheckpoint: full,
              getRestorePlan: full,
              protectedCommits: full,
            },
            options: {
              sessionBudget: { costUsd: 1_000, tokens: null },
              leaseTtlMs: LEASE_TTL_MS,
              now: () => clock,
            },
          }),
        ),
    });
    const { binding } = await claimed((await seedSession()).session_id);

    const answer = await fullApp.request("/internal/worker/protected-commits", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${binding.session_credential}`,
      },
      body: JSON.stringify(scope(binding)),
    });

    expect(answer.status).toBe(503);
    expect(
      apiErrorResponseSchema.parse(await answer.json()).error,
    ).toMatchObject({
      message:
        "The server's disk is full: Checkpoint storage could not be read",
      retryable: true,
    });
    expect(
      sink.records.filter(
        (record) => record.fields?.metric === "local_disk_full_total",
      ),
    ).toMatchObject([
      {
        level: "warn",
        fields: {
          value: 1,
          route_template: "/internal/worker/protected-commits",
        },
      },
    ]);
  });
});

describe("/internal/worker/pending-control whose caller left while it waited for storage", () => {
  type Stage = "quiet" | "authenticate" | "handle";
  const STAGES: Stage[] = ["quiet", "authenticate", "handle"];
  const PRESSURE = {
    pool_waiting: 33,
    pool_total: 8,
    pool_idle: 0,
    heartbeat_waiting: 0,
  };

  /**
   * One poll that fails at `stage` with `error` once `release` runs; `leave`
   * says whether its caller hung up first.
   */
  async function failing(stage: Stage, error: Error, leave: boolean) {
    const sink = new MemoryLogSink();
    const logger = new StructuredLogger({ sinks: [sink] });
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached = false;
    const fail = async (): Promise<never> => {
      reached = true;
      await held;
      throw error;
    };
    const principal = {
      kind: "session",
      sessionId: crypto.randomUUID(),
      attemptId: "att_1",
      leaseEpoch: 1,
      executionGeneration: 1,
      authRevision: 0,
    };
    const fake = {
      quietPendingControl: stage === "quiet" ? fail : async () => null,
      authenticate: stage === "authenticate" ? fail : async () => principal,
      pendingControl: fail,
    } as unknown as WorkerGateway;
    const polled = createApiApp({
      logger,
      registerInternalRoutes: (router) =>
        registerWorkerRoutes(router, fake, undefined, {
          logger,
          pressure: () => PRESSURE,
        }),
    });
    const caller = new AbortController();
    const answered = polled.request("/internal/worker/pending-control", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        session_id: principal.sessionId,
        turn_id: "1",
        attempt_id: "att_1",
        lease_epoch: 1,
        execution_generation: 1,
        auth_revision: 0,
        answers_after: 0,
      }),
      signal: caller.signal,
    });
    while (!reached) await Bun.sleep(1);
    if (leave) caller.abort();
    release();
    const response = await answered;
    const lines = (message: string) =>
      sink.records.filter((record) => record.message === message);
    return {
      response,
      left: lines("Worker call left by its caller"),
      unavailable: lines("Storage unavailable during API request"),
    };
  }

  for (const stage of STAGES) {
    test(`at its ${stage} step is answered empty and noted, not counted as a storage 503`, async () => {
      const { response, left, unavailable } = await failing(
        stage,
        new RequestDeadlineExceededError(),
        true,
      );
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("");
      expect(unavailable).toHaveLength(0);
      expect(left).toHaveLength(1);
      expect(left[0]).toMatchObject({
        level: "info",
        fields: {
          path: "/internal/worker/pending-control",
          line_rank: "other",
          pool_waiting: 33,
          pool_total: 8,
        },
      });
      expect(left[0]?.fields?.waited_ms).toBeNumber();
    });

    test(`at its ${stage} step with its caller still there is a storage 503`, async () => {
      const { response, left, unavailable } = await failing(
        stage,
        new RequestDeadlineExceededError(),
        false,
      );
      expect(response.status).toBe(503);
      expect(left).toHaveLength(0);
      expect(unavailable).toHaveLength(1);
    });

    test(`at its ${stage} step with another storage failure after its caller left is a storage 503`, async () => {
      const { response, left, unavailable } = await failing(
        stage,
        new ConnectionLineStalledError(),
        true,
      );
      expect(response.status).toBe(503);
      expect(left).toHaveLength(0);
      expect(unavailable).toHaveLength(1);
    });
  }
});
