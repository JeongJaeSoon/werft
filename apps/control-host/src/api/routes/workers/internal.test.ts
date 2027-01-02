import { describe, expect, test } from "bun:test";
import { RequestDeadlineExceededError } from "@werft-ai/db/pool";
import {
  createLogger,
  MemoryLogSink,
  noopTracer,
} from "@werft-ai/observability";
import {
  type ConversationRuntimeTurns,
  type EnvironmentRunStore,
  type WorkerGateway,
  WorkerGatewayError,
} from "@werft-ai/platform";
import { enrolledRuntimeTokenOf } from "../../../testing/runtime-tokens.ts";
import { createApiApp } from "../../app.ts";
import { registerInternalApiRoutes } from "./internal.ts";

const RUNTIME_BEARER = crypto.randomUUID();

// Anything past authentication is a route that answered without a bearer.
function unreachable(family: string): never {
  throw new Error(`a call without a bearer reached the ${family}`);
}
const gateway = new Proxy(
  {},
  {
    get: (_target, name) =>
      name === "authenticate" || name === "authenticateClaim"
        ? async (token: string | null) => {
            if (token === null) {
              throw new WorkerGatewayError(401, "UNAUTHORIZED", "No bearer");
            }
            return unreachable("worker gateway");
          }
        : () => unreachable("worker gateway"),
  },
) as WorkerGateway;
const turns = new Proxy(
  {},
  { get: () => () => unreachable("conversation runtime") },
) as ConversationRuntimeTurns;

const app = createApiApp({
  registerInternalRoutes: (router) =>
    registerInternalApiRoutes(router, {
      workers: gateway,
      preparations: {
        runs: new Proxy(
          {},
          { get: () => () => unreachable("preparations") },
        ) as EnvironmentRunStore,
        catalog: { repositories: {} },
        trusted: async () => [],
      },
      tracer: noopTracer,
      logger: createLogger({ sinks: [] }),
      conversationRuntime: {
        turns,
        readTools: {
          call: () => unreachable("conversation read tools"),
          decide: () => unreachable("conversation decision tools"),
        },
        runtimeTokenOf: enrolledRuntimeTokenOf([RUNTIME_BEARER]),
      },
    }),
});

// Every entry is called, middleware included: an endpoint mounted with all()
// is ALL too and the two look alike in the table. A wildcard path matches no
// endpoint of its own, so 404 is the one other answer it may give.
const internalRoutes = app.routes
  .filter(
    (route) =>
      route.path === "/internal" || route.path.startsWith("/internal/"),
  )
  .flatMap((route) =>
    (route.method === "ALL" ? ["GET", "POST"] : [route.method]).map(
      (method) => ({
        method,
        path: route.path.replace(/:[^/]+/g, "x").replace(/\*/g, "x"),
        allowed: route.path.includes("*") ? [401, 403, 404] : [401, 403],
      }),
    ),
  );

describe("every /internal route needs its own bearer", () => {
  test("the table holds both families", () => {
    expect(internalRoutes.map((route) => route.path)).toEqual(
      expect.arrayContaining([
        "/internal/worker/bootstrap-claim",
        "/internal/worker/attempts/x/extensions/x",
        "/internal/conversation-runtime/next-turn",
        "/internal/conversation-runtime/turn-result",
      ]),
    );
  });

  test.each(internalRoutes)(
    "$method $path without a bearer is refused",
    async ({ method, path, allowed }) => {
      const response = await app.request(path, {
        method,
        headers: { "content-type": "application/json" },
        ...(method === "GET" || method === "HEAD" ? {} : { body: "{}" }),
      });
      expect(allowed).toContain(response.status);
    },
  );
});

describe("the listener's logger and storage pressure reach the worker routes", () => {
  test("a poll its caller left while it waited is noted with the pool's counts", async () => {
    const sink = new MemoryLogSink();
    const fake = {
      quietPendingControl: async () => {
        throw new RequestDeadlineExceededError();
      },
    } as unknown as WorkerGateway;
    const wired = createApiApp({
      registerInternalRoutes: (router) =>
        registerInternalApiRoutes(router, {
          workers: fake,
          preparations: {
            runs: {} as EnvironmentRunStore,
            catalog: { repositories: {} },
            trusted: async () => [],
          },
          tracer: noopTracer,
          logger: createLogger({ sinks: [sink] }),
          storagePressure: () => ({
            pool_waiting: 33,
            pool_total: 8,
            pool_idle: 0,
            heartbeat_waiting: 0,
          }),
        }),
    });
    const caller = new AbortController();
    caller.abort();
    const response = await wired.request("/internal/worker/pending-control", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        session_id: crypto.randomUUID(),
        turn_id: "1",
        attempt_id: "att_1",
        lease_epoch: 1,
        execution_generation: 1,
        auth_revision: 0,
        answers_after: 0,
      }),
      signal: caller.signal,
    });
    expect(response.status).toBe(200);
    const left = sink.records.filter(
      (record) => record.message === "Worker call left by its caller",
    );
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({
      level: "info",
      fields: { pool_waiting: 33, pool_total: 8 },
    });
  });
});
