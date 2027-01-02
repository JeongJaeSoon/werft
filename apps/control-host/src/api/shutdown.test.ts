import { describe, expect, jest, test } from "bun:test";
import { createServer, type Socket } from "node:net";
import { createEnforcedPool, LINE_STALL_MS } from "@werft-ai/db/pool";
import {
  createLogger,
  MemoryLogSink,
  StructuredLogger,
} from "@werft-ai/observability";
import type { ListenerFetch } from "./ambiguous-path.ts";
import { createApiApp } from "./app.ts";
import { createShutdown, type Listener, type Resource } from "./shutdown.ts";

function recorder() {
  const steps: string[] = [];
  const logger = {
    info: (message: string) => steps.push(`info: ${message}`),
    warn: (message: string) => steps.push(`warn: ${message}`),
    error: (message: string) => steps.push(`error: ${message}`),
  };
  const exits: number[] = [];
  return { steps, logger, exits, exit: (code: number) => exits.push(code) };
}

// A listener whose in-flight work finishes when the test says so.
function listener(steps: string[]) {
  let finish: () => void = () => {};
  const drained = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const fake: Listener & { finish(): void } = {
    pendingRequests: 1,
    stop(force) {
      steps.push(force ? "listener: close connections" : "listener: stop");
      if (force) finish();
      return force ? Promise.resolve() : drained;
    },
    finish() {
      steps.push("listener: drained");
      finish();
    },
  };
  return fake;
}

function resource(steps: string[], name: string, fail = false): Resource {
  return {
    name,
    async close() {
      steps.push(`close: ${name}`);
      if (fail) throw new Error("close failed");
    },
  };
}

const ready = async () => ({ ready: true }) as const;

describe("createShutdown", () => {
  test("withdraws readiness, stops accepting, drains, then closes resources in order", async () => {
    const { steps, logger, exits, exit } = recorder();
    const shutdown = createShutdown({
      logger,
      exit,
      farewellMs: 0,
      drainMs: 60_000,
    });
    const probe = shutdown.readiness(ready);
    const server = listener(steps);
    expect(await probe()).toEqual({ ready: true });
    expect(shutdown.stopWaiting.aborted).toBe(false);
    shutdown.stopWaiting.addEventListener("abort", () =>
      steps.push("long polls: stop waiting"),
    );

    const done = shutdown.run(
      "SIGTERM",
      [server],
      [resource(steps, "event-listener"), resource(steps, "pool")],
    );
    expect(await probe()).toMatchObject({ ready: false, check: "shutdown" });
    // Nothing is closed while a request is still in flight.
    await Bun.sleep(5);
    expect(steps).not.toContain("close: pool");
    server.finish();
    await done;

    expect(steps).toEqual([
      "info: Shutdown started; readiness withdrawn",
      "listener: stop",
      "long polls: stop waiting",
      "info: Stopped accepting connections",
      "listener: drained",
      "info: In-flight requests drained",
      "close: event-listener",
      "close: pool",
      "info: Connections closed; exiting",
    ]);
    expect(exits).toEqual([0]);
  });

  test("model check: the farewell holds the listeners open while readiness is already withdrawn and leaving() is true", async () => {
    const { steps, logger, exits, exit } = recorder();
    const shutdown = createShutdown({
      logger,
      exit,
      farewellMs: 40,
      drainMs: 60_000,
    });
    const probe = shutdown.readiness(ready);
    const server = listener(steps);
    shutdown.stopWaiting.addEventListener("abort", () =>
      steps.push("long polls: stop waiting"),
    );
    expect(shutdown.leaving()).toBe(false);

    const done = shutdown.run("SIGTERM", [server], [resource(steps, "pool")]);
    expect(shutdown.leaving()).toBe(true);
    expect(await probe()).toMatchObject({ ready: false, check: "shutdown" });
    await Bun.sleep(15);
    expect(steps).toEqual(["info: Shutdown started; readiness withdrawn"]);
    expect(shutdown.leaving()).toBe(true);

    await Bun.sleep(60);
    server.finish();
    await done;
    expect(steps).toEqual([
      "info: Shutdown started; readiness withdrawn",
      "listener: stop",
      "long polls: stop waiting",
      "info: Stopped accepting connections",
      "listener: drained",
      "info: In-flight requests drained",
      "close: pool",
      "info: Connections closed; exiting",
    ]);
    expect(exits).toEqual([0]);
  });

  test("a second signal during the farewell exits at once and the first run does not go on", async () => {
    const { steps, logger, exits, exit } = recorder();
    const shutdown = createShutdown({
      logger,
      exit,
      farewellMs: 60_000,
      drainMs: 60_000,
    });
    const server = listener(steps);
    const first = shutdown.run("SIGTERM", [server], [resource(steps, "pool")]);
    await shutdown.run("SIGTERM", [server], [resource(steps, "pool")]);
    expect(exits).toEqual([1]);
    expect(steps).toEqual([
      "info: Shutdown started; readiness withdrawn",
      "warn: Shutdown signal repeated; exiting without draining",
    ]);
    await first;
    expect(steps).toHaveLength(2);
    expect(exits).toEqual([1]);
  });

  test("closes connections still open at the drain deadline, then the resources", async () => {
    const { steps, logger, exits, exit } = recorder();
    const shutdown = createShutdown({
      logger,
      exit,
      farewellMs: 0,
      drainMs: 10,
    });
    await shutdown.run("SIGTERM", [listener(steps)], [resource(steps, "pool")]);

    expect(steps).toEqual([
      "info: Shutdown started; readiness withdrawn",
      "listener: stop",
      "info: Stopped accepting connections",
      "warn: Drain deadline passed; closing open connections",
      "listener: close connections",
      "close: pool",
      "info: Connections closed; exiting",
    ]);
    expect(exits).toEqual([0]);
  });

  test("exits non-zero when closing runs past its budget", async () => {
    const { steps, logger, exits, exit } = recorder();
    const shutdown = createShutdown({
      logger,
      exit,
      farewellMs: 0,
      drainMs: 60_000,
      closeMs: 20,
    });
    const stuck: Resource = {
      name: "pool",
      close: () => new Promise(() => {}),
    };
    await shutdown.run(
      "SIGTERM",
      [],
      [resource(steps, "event-listener"), stuck],
    );
    expect(steps).toEqual([
      "info: Shutdown started; readiness withdrawn",
      "info: Stopped accepting connections",
      "info: In-flight requests drained",
      "close: event-listener",
      "error: Closing resources ran out of time; exiting anyway",
    ]);
    expect(exits).toEqual([1]);
  });

  test("keeps closing after one resource fails and exits non-zero", async () => {
    const { steps, logger, exits, exit } = recorder();
    const shutdown = createShutdown({
      logger,
      exit,
      farewellMs: 0,
      drainMs: 60_000,
    });
    await shutdown.run(
      "SIGTERM",
      [],
      [resource(steps, "event-listener", true), resource(steps, "pool")],
    );
    expect(steps).toContain("error: Closing a resource failed during shutdown");
    expect(steps).toContain("close: pool");
    expect(exits).toEqual([1]);
  });

  test("an answer says keep-alive while running and close once shutdown has started", async () => {
    const { steps, logger, exit } = recorder();
    const shutdown = createShutdown({
      logger,
      exit,
      farewellMs: 0,
      drainMs: 60_000,
    });
    const fetch = shutdown.front(() => new Response("ok"));
    const ask = (headers: Record<string, string> = {}) =>
      fetch(new Request("http://api.test/x", { headers }));

    expect((await ask()).headers.get("connection")).toBe("keep-alive");
    expect((await ask({ connection: "close" })).headers.get("connection")).toBe(
      null,
    );
    const givenUp = shutdown.front(
      () => new Response("no", { headers: { connection: "close" } }),
    );
    expect(
      (await givenUp(new Request("http://api.test/x"))).headers.get(
        "connection",
      ),
    ).toBe("close");
    const server = listener(steps);
    const done = shutdown.run("SIGTERM", [server], []);
    expect((await ask()).headers.get("connection")).toBe("close");
    server.finish();
    await done;
  });

  test("a request that came in after Bun's drain answers before any resource closes, and one after that gets a retryable 503 without reaching the handler", async () => {
    const { steps, logger, exits, exit } = recorder();
    const shutdown = createShutdown({
      logger,
      exit,
      farewellMs: 0,
      drainMs: 60_000,
    });
    let answer: () => void = () => {};
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    let handled = 0;
    const fetch = shutdown.front(async () => {
      handled += 1;
      await answered;
      return new Response("ok");
    });
    // On a kept-alive connection, which Bun's stop leaves open and serves.
    const late = fetch(new Request("http://api.test/x"));
    const done = shutdown.run("SIGTERM", [], [resource(steps, "pool")]);
    await Bun.sleep(5);
    expect(steps).not.toContain("close: pool");

    answer();
    expect((await late).headers.get("connection")).toBe("close");
    await done;
    expect(steps).toContain("close: pool");
    expect(exits).toEqual([0]);

    const refused = await fetch(new Request("http://api.test/x"));
    expect(handled).toBe(1);
    expect(refused.status).toBe(503);
    expect(refused.headers.get("connection")).toBe("close");
    expect(refused.headers.get("retry-after")).toBe("1");
    expect(await refused.json()).toMatchObject({
      error: { code: "BACKEND_UNAVAILABLE", retryable: true },
    });
  });

  test("a handler still running at the drain deadline does not hold the resources open", async () => {
    const { steps, logger, exits, exit } = recorder();
    const shutdown = createShutdown({
      logger,
      exit,
      farewellMs: 0,
      drainMs: 10,
    });
    const fetch = shutdown.front(() => new Promise<Response>(() => {}));
    void fetch(new Request("http://api.test/x"));
    await shutdown.run("SIGTERM", [], [resource(steps, "pool")]);
    expect(steps).toContain(
      "warn: Drain deadline passed; closing open connections",
    );
    expect(steps).toContain("close: pool");
    expect(exits).toEqual([0]);
  });

  test("a second signal exits at once without waiting for the drain", async () => {
    const { steps, logger, exits, exit } = recorder();
    const shutdown = createShutdown({
      logger,
      exit,
      farewellMs: 0,
      drainMs: 60_000,
    });
    const server = listener(steps);
    const first = shutdown.run("SIGINT", [server], [resource(steps, "pool")]);
    await shutdown.run("SIGINT", [server], [resource(steps, "pool")]);
    expect(exits).toEqual([1]);
    expect(steps).not.toContain("close: pool");
    server.finish();
    await first;
  });
});

// AuthenticationOk and ReadyForQuery: all pg needs to call itself connected.
const STARTUP_DONE = Buffer.from([
  0x52, 0, 0, 0, 8, 0, 0, 0, 0, 0x5a, 0, 0, 0, 5, 0x49,
]);

describe("a request waiting in the pool's line through a shutdown", () => {
  // A pool of one connection, already held, in front of a database that
  // never answers a statement: every request's key lookup waits in the
  // line behind the holder.
  const heldPool = async () => {
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => sockets.delete(socket));
      socket.once("data", () => socket.write(STARTUP_DONE));
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as { port: number };
    const pool = createEnforcedPool(
      `postgresql://user@127.0.0.1:${port}/sessions`,
      createLogger(),
      "api",
      { connectMs: 2_000, statementMs: 2_000, queryMs: 4_000 },
      { max: 1 },
    );
    const holder = await pool.connect();
    const app = createApiApp({
      logger: new StructuredLogger({ sinks: [new MemoryLogSink()] }),
      keyStore: {
        async find() {
          const client = await pool.connect();
          client.release();
          return null;
        },
      },
    });
    return {
      pool,
      holder,
      app,
      close: () => {
        if (!pool.ending) void pool.end();
        for (const socket of sockets) socket.destroy();
        server.close();
      },
    };
  };
  const ask = (fetch: ListenerFetch<[]>) => {
    const watch = {
      response: undefined as Response | undefined,
      answered: Promise.resolve(
        fetch(
          new Request("http://api.test/v1", {
            headers: { authorization: "Bearer csp_any" },
          }),
        ),
      ).then((response) => {
        watch.response = response;
        return response;
      }),
    };
    return watch;
  };
  // Lets every reaction already queued run, for code under fake timers.
  const settle = async () => {
    for (let turn = 0; turn < 200; turn++) await Promise.resolve();
  };
  const inLine = async (pool: { waitingCount: number }) => {
    for (let turn = 0; turn < 200 && pool.waitingCount === 0; turn++) {
      await Bun.sleep(1);
    }
    expect(pool.waitingCount).toBe(1);
  };
  const isRetryable503 = async (response: Response) => {
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("1");
    expect(await response.json()).toMatchObject({
      error: { code: "BACKEND_UNAVAILABLE", retryable: true },
    });
  };

  test("gets its turn when the holder gives the client back, and answers with connection: close", async () => {
    const { pool, holder, app, close } = await heldPool();
    const { logger, exits, exit } = recorder();
    try {
      const shutdown = createShutdown({ logger, exit, farewellMs: 0 });
      const request = ask(shutdown.front((r: Request) => app.fetch(r)));
      await inLine(pool);
      const done = shutdown.run(
        "SIGTERM",
        [],
        [{ name: "pool", close: () => pool.end() }],
      );
      holder.release();
      const response = await request.answered;
      // The key lookup ran: no key was found, so no storage failure.
      expect(response.status).toBe(401);
      expect(response.headers.get("connection")).toBe("close");
      await done;
      expect(exits).toEqual([0]);
    } finally {
      close();
    }
  });

  test("still in line when the drain ends and the pool closes, gets a retryable 503 at once and does not hold the close", async () => {
    const { pool, holder, app, close } = await heldPool();
    const { logger, exits, exit } = recorder();
    try {
      // Stands for a drain cut at its deadline with the request still in
      // line behind a holder that outlasts it.
      const shutdown = createShutdown({
        logger,
        exit,
        farewellMs: 0,
        drainMs: 10,
      });
      const request = ask(shutdown.front((r: Request) => app.fetch(r)));
      await inLine(pool);
      const started = performance.now();
      const done = shutdown.run(
        "SIGTERM",
        [],
        [{ name: "pool", close: () => pool.end() }],
      );
      // A handler cut mid-statement gives its client back once the
      // statement fails.
      setTimeout(() => holder.release(), 100);
      const response = await request.answered;
      await isRetryable503(response);
      expect(response.headers.get("connection")).toBe("close");
      // Turned away by the close, not by the line's own 5 seconds.
      expect(performance.now() - started).toBeLessThan(LINE_STALL_MS);
      await done;
      // Inside SHUTDOWN_CLOSE_MS: the pool closed once the holder was back.
      expect(exits).toEqual([0]);
      expect(pool.waitingCount).toBe(0);
    } finally {
      close();
    }
  });

  test.each([
    ["while the API runs", false, "keep-alive"],
    ["once shutdown has started", true, "close"],
  ])(
    "that lets nobody in for 5 seconds gets a retryable 503, and not a millisecond sooner, %s",
    async (_when, stopping, connection) => {
      const { pool, holder, app, close } = await heldPool();
      const { logger, exits, exit } = recorder();
      jest.useFakeTimers();
      try {
        const shutdown = createShutdown({ logger, exit, farewellMs: 0 });
        const request = ask(shutdown.front((r: Request) => app.fetch(r)));
        for (let turn = 0; turn < 50 && pool.waitingCount === 0; turn++) {
          await settle();
        }
        expect(pool.waitingCount).toBe(1);
        const done = stopping ? shutdown.run("SIGTERM", [], []) : undefined;
        jest.advanceTimersByTime(LINE_STALL_MS - 1);
        await settle();
        expect(request.response).toBeUndefined();
        jest.advanceTimersByTime(1);
        const response = await request.answered;
        await isRetryable503(response);
        expect(response.headers.get("connection")).toBe(connection);
        await done;
        expect(exits).toEqual(stopping ? [0] : []);
      } finally {
        jest.useRealTimers();
        holder.release();
        close();
      }
    },
  );
});
