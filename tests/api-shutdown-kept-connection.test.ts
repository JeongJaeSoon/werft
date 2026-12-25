import { afterEach, describe, expect, test } from "bun:test";
import {
  conversationIdSchema,
  conversationInputIdSchema,
  conversationRuntimeIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  type NextInputRequest,
} from "@werft-ai/contracts";
import {
  type ConversationRuntimeTurns,
  createConversationRuntimeTurns,
  createMemoryConversationTurnQueue,
  createWorkerGateway,
  type WorkerGateway,
  type WorkerUnitOfWork,
} from "@werft-ai/platform";
import { acceptAllCheckpoints } from "@werft-ai/platform/testing/checkpoints";
import { WorkerGatewayRequestError } from "@werft-ai/runtime-core";
import type { ListenerFetch } from "../apps/control-host/src/api/ambiguous-path.ts";
import { createApiApp } from "../apps/control-host/src/api/app.ts";
import { registerConversationRuntimeRoutes } from "../apps/control-host/src/api/routes/workers/conversation-runtime.ts";
import { registerWorkerRoutes } from "../apps/control-host/src/api/routes/workers/worker.ts";
import { createShutdown } from "../apps/control-host/src/api/shutdown.ts";
import { enrolledRuntimeTokenOf } from "../apps/control-host/src/testing/runtime-tokens.ts";
import { createProxyLogger } from "../apps/egress-proxy/src/logger.ts";
import { startEgressProxy } from "../apps/egress-proxy/src/proxy.ts";
import { HttpConversationTurnSource } from "../apps/worker/src/conversation/turn-source.ts";
import { HttpWorkerGatewayClient } from "../apps/worker/src/gateway-client.ts";
import { until } from "./until.ts";

// An idle worker's /next-input poll, through the egress proxy, to an API
// replica that is told to stop: the replica answers the poll empty at once,
// the worker asks again at once, and what its next poll meets decides whether
// the worker lives through a rollout.

const stops: Array<() => unknown> = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

type Scene = {
  /** How the listener serves the handler. */
  serve(
    handler: ListenerFetch<[]>,
    shutdown: ReturnType<typeof createShutdown>,
  ): ListenerFetch<[]>;
};

async function rollout({ serve }: Scene) {
  let poolEnded = false;
  let stopped = false;
  let afterStop = 0;
  let held: () => void = () => undefined;
  const holding = new Promise<void>((resolve) => {
    held = resolve;
  });
  // One statement: refused once the pool has ended, as pg-pool refuses it.
  const query = async (): Promise<void> => {
    if (poolEnded) {
      throw new Error("Cannot use a pool after calling end on the pool");
    }
    await Bun.sleep(1);
  };
  const shutdown = createShutdown({
    logger: { info() {}, warn() {}, error() {} },
    exit: () => undefined,
    farewellMs: 0,
  });
  // The gateway route in small: authenticate, wait for input until told to
  // stop waiting, read once more, answer empty. A failure nothing mapped is
  // the app's 500.
  const handler = async (): Promise<Response> => {
    if (stopped) afterStop += 1;
    try {
      await query();
      if (!shutdown.stopWaiting.aborted) {
        held();
        await new Promise<void>((resolve) =>
          shutdown.stopWaiting.addEventListener("abort", () => resolve(), {
            once: true,
          }),
        );
      }
      await query();
      return Response.json({
        input: null,
        lease_expires_at: new Date().toISOString(),
      });
    } catch {
      return Response.json(
        {
          error: {
            code: "INTERNAL_ERROR",
            message: "Internal server error",
            retryable: false,
            request_id: crypto.randomUUID(),
            details: null,
          },
        },
        { status: 500 },
      );
    }
  };
  const api = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch: serve(handler, shutdown),
  });
  stops.push(() => api.stop(true));
  // Read now: a stopped server no longer says which port it had.
  const port = api.port ?? 0;
  const proxy = await startEgressProxy({
    // The API listens on loopback, which a proxy holds as its own.
    selfAddresses: () => [],
    logger: createProxyLogger("error", () => undefined),
    policy: { allow: [], allowPrivate: [{ host: "api.test", port }] },
    port: 0,
    resolve: async () => ["127.0.0.1"],
  });
  stops.push(() => proxy.stop());
  const gateway = new HttpWorkerGatewayClient({
    baseUrl: `http://api.test:${port}`,
    credential: crypto.randomUUID(),
    requestTimeoutMs: 10_000,
    fetch: (input, init) =>
      fetch(input, { ...init, proxy: `http://127.0.0.1:${proxy.port}` }),
  });
  // As the worker's loop: an empty answer is asked again at once, and the
  // first failure is what the worker has to judge.
  const met = (async () => {
    for (;;) {
      try {
        await gateway.nextInput({} as NextInputRequest);
      } catch (error) {
        if (!(error instanceof WorkerGatewayRequestError)) throw error;
        return { status: error.status, retryable: error.retryable };
      }
    }
  })();
  await holding;
  stopped = true;
  // The poll in flight when the signal came counts as before it.
  afterStop = 0;
  const done = shutdown.run(
    "SIGTERM",
    [api],
    [
      {
        name: "pool",
        // Held closed, as a replica is between its pool ending and its exit,
        // until the worker has met what this replica leaves it.
        close: async () => {
          poolEnded = true;
          await met;
        },
      },
    ],
  );
  const failure = await met;
  await done;
  return { ...failure, afterStop };
}

test("while the API runs, its answers say keep-alive and the proxy sends every request down one connection", async () => {
  const peers = new Set<number>();
  const shutdown = createShutdown({
    logger: { info() {}, warn() {}, error() {} },
    exit: () => undefined,
  });
  const api = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: shutdown.front(
      (
        request: Request,
        server: { requestIP(r: Request): { port: number } | null },
      ) => {
        peers.add(server.requestIP(request)?.port ?? 0);
        return new Response("ok");
      },
    ),
  });
  stops.push(() => api.stop(true));
  const port = api.port ?? 0;
  const proxy = await startEgressProxy({
    selfAddresses: () => [],
    logger: createProxyLogger("error", () => undefined),
    policy: { allow: [], allowPrivate: [{ host: "api.test", port }] },
    port: 0,
    resolve: async () => ["127.0.0.1"],
  });
  stops.push(() => proxy.stop());
  for (let i = 0; i < 5; i += 1) {
    // A fresh client connection each time, as one heartbeat after another.
    const answer = await fetch(`http://api.test:${port}/beat`, {
      keepalive: false,
      proxy: `http://127.0.0.1:${proxy.port}`,
    });
    expect(await answer.text()).toBe("ok");
  }
  expect(peers.size).toBe(1);
});

describe("an idle worker's poll through the egress proxy while its API replica shuts down", () => {
  test("the API as served now takes no request after the signal, and the worker meets a failure it sends again", async () => {
    const met = await rollout({
      serve: (handler, shutdown) => shutdown.front(handler),
    });
    // Nothing listens on the stopped replica's port here, where a Service
    // would have handed the new connection to another replica.
    expect(met).toEqual({ status: 502, retryable: true, afterStop: 0 });
  });

  test("an API from before it said keep-alive is not sent the next poll on the kept connection either", async () => {
    const met = await rollout({ serve: (handler) => handler });
    expect(met).toEqual({ status: 502, retryable: true, afterStop: 0 });
  });

  // Up to Bun 1.3.14 a stopped server went on answering a kept connection,
  // so this replica got the polls back until one met the closed pool: a 500
  // the worker does not send again, which ended it. Bun now ends a kept
  // connection at its next request, unread. The proxy does not send a POST
  // twice: it answers that poll 502, which the worker sends again itself.
  test("a replica that says keep-alive through its shutdown is not sent the next poll either, and the worker meets a failure it sends again, never the closed pool", async () => {
    const met = await rollout({
      serve: (handler) => async (request) => {
        const response = await handler(request);
        response.headers.set("connection", "keep-alive");
        return response;
      },
    });
    expect(met).toEqual({ status: 502, retryable: true, afterStop: 0 });
  });
});

/** An API app on loopback, behind a real egress proxy as a container meets it. */
async function behindProxy(app: {
  fetch(request: Request): Response | Promise<Response>;
}) {
  const api = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch: (request) => app.fetch(request),
  });
  stops.push(() => api.stop(true));
  const port = api.port ?? 0;
  const proxy = await startEgressProxy({
    selfAddresses: () => [],
    logger: createProxyLogger("error", () => undefined),
    policy: { allow: [], allowPrivate: [{ host: "api.test", port }] },
    port: 0,
    resolve: async () => ["127.0.0.1"],
  });
  stops.push(() => proxy.stop());
  return {
    baseUrl: `http://api.test:${port}`,
    fetch: (input: string, init: RequestInit) =>
      fetch(input, { ...init, proxy: `http://127.0.0.1:${proxy.port}` }),
  };
}

// A runtime or worker that goes down while its long-poll waits closes its
// socket to the proxy, which closes its own to the API: whatever the poll
// handed out after that, nobody would run or report.
describe("a poll whose caller goes down while it waits, through the egress proxy", () => {
  test("the conversation runtime's next-turn leases no turn queued after it left, and the next runtime's poll takes it", async () => {
    const BEARER = ["runtime", "bearer", "for", "this", "test"].join("-");
    const real = createConversationRuntimeTurns({
      queue: createMemoryConversationTurnQueue(),
    });
    const told: Array<AbortSignal | undefined> = [];
    const polls: Array<Promise<unknown>> = [];
    const turns: ConversationRuntimeTurns = {
      ...real,
      nextTurn(input) {
        told.push(input.stop);
        const poll = real.nextTurn(input);
        polls.push(poll);
        return poll;
      },
    };
    const api = await behindProxy(
      createApiApp({
        registerInternalRoutes: (router) =>
          registerConversationRuntimeRoutes(router, {
            turns,
            readTools: {
              call: async () => ({ outcome: "read", text: "{}" }),
              decide: async () => ({ outcome: "accepted" }),
            },
            runtimeTokenOf: enrolledRuntimeTokenOf([BEARER]),
          }),
      }),
    );
    const runtime = () =>
      new HttpConversationTurnSource({
        baseUrl: api.baseUrl,
        token: BEARER,
        runtimeId: conversationRuntimeIdSchema.parse(crypto.randomUUID()),
        waitMs: 20_000,
        requestTimeoutMs: 10_000,
        fetch: api.fetch,
      });

    const down = new AbortController();
    const dead = runtime()
      .next(down.signal)
      .catch(() => "cut");
    await until(async () => told[0], "the poll to wait");
    down.abort();
    await until(
      async () => (told[0]?.aborted === true ? true : undefined),
      "the API to hear the runtime leave",
      2_000,
    );
    const turnId = conversationTurnIdSchema.parse(crypto.randomUUID());
    await real.queue.enqueue(
      {
        turn_id: turnId,
        scope: {
          workspace_id: crypto.randomUUID(),
          agent_id: crypto.randomUUID(),
          conversation_id: conversationIdSchema.parse(crypto.randomUUID()),
          topic_id: conversationTopicIdSchema.parse(crypto.randomUUID()),
        },
        model: "claude-haiku-5",
        provider: {
          kind: "anthropic",
          endpoint: "https://api.anthropic.com",
          auth: { kind: "egress_token", token: ["wec", "one-call"].join("_") },
        },
        call: { max_tokens: 1_024 },
        input: { id: crypto.randomUUID(), text: "hello" },
        fresh_input: { id: crypto.randomUUID(), text: "hello" },
      },
      {
        inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
        attempt: 1,
        priorityClass: "called",
        requester: { kind: "user", id: "U0QUEUE" },
        takeBy: new Date(Date.now() + 30_000),
      },
    );
    expect(await polls[0]).toBeNull();
    expect(await dead).toBe("cut");
    expect(await real.queue.outcome(turnId, new Date())).toBe("pending");

    const next = await runtime().next(new AbortController().signal);
    expect(next?.turn_id).toBe(turnId);
  });

  test("a worker's next-input reads nothing under the fence once the worker left, and the input queued then waits for its next poll", async () => {
    const principal = {
      kind: "session",
      attemptId: "att_1",
      sessionId: crypto.randomUUID(),
      leaseEpoch: 1,
      executionGeneration: 1,
      authRevision: 0,
    } as const;
    let queued = false;
    let fenced = 0;
    const real = createWorkerGateway({
      work: {
        resolveCredential: async () => principal,
        nextInputPending: async () => queued,
        nextInputAtomic: async (input) => {
          fenced += 1;
          return {
            outcome: "ok",
            leaseExpiresAt: new Date(input.now.getTime() + 30_000),
            input: queued
              ? {
                  turnId: "1",
                  inputId: "7",
                  message: "go",
                  deliveryStartedAt: input.now,
                  actorId: null,
                  traceContext: null,
                  memoryAccess: "off",
                }
              : null,
          };
        },
      } as Partial<WorkerUnitOfWork> as WorkerUnitOfWork,
      catalog: { connections: {}, repositories: {} },
      checkpoints: acceptAllCheckpoints,
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
        pollIntervalMs: 20,
      },
    });
    const told: Array<AbortSignal | undefined> = [];
    const polls: Array<Promise<unknown>> = [];
    const gateway: WorkerGateway = {
      ...real,
      nextInput(on, request, gone) {
        told.push(gone);
        const poll = real.nextInput(on, request, gone);
        polls.push(poll.catch((error: unknown) => ({ rejected: error })));
        return poll;
      },
    };
    const api = await behindProxy(
      createApiApp({
        registerInternalRoutes: (router) =>
          registerWorkerRoutes(router, gateway),
      }),
    );
    const down = new AbortController();
    const worker = (signal?: AbortSignal) =>
      new HttpWorkerGatewayClient({
        baseUrl: api.baseUrl,
        credential: crypto.randomUUID(),
        requestTimeoutMs: 10_000,
        fetch: (input, init) =>
          api.fetch(input, {
            ...init,
            ...(signal === undefined
              ? {}
              : {
                  signal:
                    init.signal == null
                      ? signal
                      : AbortSignal.any([init.signal, signal]),
                }),
          }),
      });
    const request = {
      session_id: principal.sessionId,
      turn_id: null,
      attempt_id: principal.attemptId,
      lease_epoch: principal.leaseEpoch,
      execution_generation: principal.executionGeneration,
      auth_revision: principal.authRevision,
      wait_ms: 20_000,
    };

    const dead = worker(down.signal)
      .nextInput(request)
      .catch(() => "cut");
    await until(async () => told[0], "the poll to wait");
    await until(
      async () => (fenced === 1 ? true : undefined),
      "the poll's first read",
    );
    down.abort();
    await until(
      async () => (told[0]?.aborted === true ? true : undefined),
      "the API to hear the worker leave",
      2_000,
    );
    queued = true;
    expect(await polls[0]).toEqual({ rejected: told[0]?.reason });
    expect(await dead).toBe("cut");
    expect(fenced).toBe(1);

    const next = await worker().nextInput(request);
    expect(next.input?.turn_id).toBe("1");
  });
});
