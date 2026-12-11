import { afterEach, describe, expect, test } from "bun:test";
import type { NextInputRequest } from "@werft-ai/contracts";
import { WorkerGatewayRequestError } from "@werft-ai/runtime-core";
import type { ListenerFetch } from "../apps/control-host/src/api/ambiguous-path.ts";
import { createShutdown } from "../apps/control-host/src/api/shutdown.ts";
import { createProxyLogger } from "../apps/egress-proxy/src/logger.ts";
import { startEgressProxy } from "../apps/egress-proxy/src/proxy.ts";
import { HttpWorkerGatewayClient } from "../apps/worker/src/gateway-client.ts";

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
