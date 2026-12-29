import { describe, expect, jest, spyOn, test } from "bun:test";
import { createServer, type Socket } from "node:net";
import { createLogger } from "@werft-ai/observability";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, type PoolClient } from "pg";
import { parseIntoClientConfig } from "pg-connection-string";
import {
  ConnectionLineStalledError,
  connectionFailureKind,
  connectionHost,
  createEnforcedPool,
  EvictOnReadTimeoutClient,
  enforcedConfig,
  goesFirstInLine,
  IDLE_IN_TRANSACTION_MS,
  isConnectionFailure,
  JOB_POOL_TIMEOUTS,
  LINE_STALL_MS,
  type LinePlace,
  type LineRank,
  LookupEveryTimeSocket,
  RequestDeadline,
  RequestDeadlineExceededError,
  returnsStar,
  runWithDeadline,
  runWithLineRank,
  runWithRequestSignal,
} from "./pool.ts";

const url =
  "postgresql://user:secret@db.internal:5433/sessions?statement_timeout=0&query_timeout=0&application_name=api";

test("only a star the statement itself returns counts", () => {
  const starred = [
    "SELECT * FROM sessions",
    "SELECT s.id, (SELECT 1), t.* FROM sessions s, turns t",
    "WITH a AS (SELECT id FROM turns) SELECT DISTINCT * FROM a",
    "UPDATE turns SET step = 1 RETURNING *",
  ];
  const explicit = [
    "SELECT count(*) FROM sessions",
    "SELECT id FROM (SELECT * FROM (SELECT * FROM turns) a) b",
    "WITH a AS (SELECT * FROM turns) SELECT id FROM a WHERE EXISTS (SELECT * FROM a)",
  ];
  expect(starred.map(returnsStar)).toEqual(starred.map(() => true));
  expect(explicit.map(returnsStar)).toEqual(explicit.map(() => false));
});

describe("pool configuration", () => {
  test("keeps the URL's connection details but not its timeout overrides", () => {
    const config = enforcedConfig(
      url,
      {
        connectMs: 1_000,
        statementMs: 2_000,
        queryMs: 4_000,
      },
      "scheduler",
    );
    expect(config).toMatchObject({
      host: "db.internal",
      port: 5433,
      database: "sessions",
      user: "user",
      password: "secret",
      application_name: "api+moved-calls",
      connectionTimeoutMillis: 1_000,
      statement_timeout: 2_000,
      query_timeout: 4_000,
      idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_MS,
    });
    expect(config).not.toHaveProperty("connectionString");
  });

  test("names the connection after its role unless the URL names it", () => {
    expect(
      enforcedConfig(
        "postgresql://user@db.internal/sessions",
        JOB_POOL_TIMEOUTS,
        "scheduler",
      ).application_name,
    ).toBe("werft:scheduler+moved-calls");
  });

  test("a job pool keeps the job limits whatever the URL asks for", () => {
    const pool = createEnforcedPool(
      url,
      createLogger(),
      "scheduler",
      JOB_POOL_TIMEOUTS,
    );
    try {
      expect(pool.options).toMatchObject({
        connectionTimeoutMillis: JOB_POOL_TIMEOUTS.connectMs,
        statement_timeout: JOB_POOL_TIMEOUTS.statementMs,
        query_timeout: JOB_POOL_TIMEOUTS.queryMs,
        max: 10,
      });
      expect(pool.listenerCount("error")).toBe(1);
    } finally {
      void pool.end();
    }
  });

  test("a release handle from an earlier checkout cannot release the next one", () => {
    const client = new EvictOnReadTimeoutClient();
    const released: string[] = [];
    // What pg-pool does on each checkout.
    client.release = () => released.push("a");
    const releaseA = client.release;
    releaseA();
    client.release = () => released.push("b");
    const deadline = new RequestDeadline(performance.now() + 60_000);
    let evicted = 0;
    (client as unknown as { evict: () => void }).evict = () => {
      evicted += 1;
    };
    client.holdFor(deadline);
    // A late cleanup from the first holder.
    releaseA();
    releaseA();
    expect(released).toEqual(["a"]);
    // B is still checked out and still held by its deadline.
    deadline.expire();
    expect(evicted).toBe(1);
    client.release();
    client.release();
    expect(released).toEqual(["a", "b"]);
  });
});

// AuthenticationOk and ReadyForQuery: all pg needs to call itself connected.
const STARTUP_DONE = Buffer.from([
  0x52, 0, 0, 0, 8, 0, 0, 0, 0, 0x5a, 0, 0, 0, 5, 0x49,
]);

describe("a client whose connection is gone", () => {
  // Finishes the startup, then drops the connection on the first statement,
  // as a backend terminated with a BEGIN in flight does.
  const fakePostgres = async () => {
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      let started = false;
      sockets.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => sockets.delete(socket));
      socket.on("data", () => {
        if (started) {
          socket.destroy();
          return;
        }
        started = true;
        socket.write(STARTUP_DONE);
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as { port: number };
    const pool = createEnforcedPool(
      `postgresql://user@127.0.0.1:${port}/sessions`,
      createLogger(),
      "api",
      { connectMs: 500, statementMs: 2_000, queryMs: 4_000 },
      { max: 2 },
    );
    // What pg-pool counts: one "release" per client handed back.
    const seen = { releases: 0, drops: 0 };
    pool.on("release", () => {
      seen.releases += 1;
    });
    pool.on("error", () => {
      seen.drops += 1;
    });
    return {
      pool,
      seen,
      dropConnections: () => {
        for (const socket of sockets) {
          socket.destroy();
        }
      },
      // Not awaited: a pool still counting a dead client never finishes end().
      close: () => {
        void pool.end();
        server.close();
      },
    };
  };
  const ended = (client: { once: (event: "end", done: () => void) => void }) =>
    new Promise<void>((resolve) => client.once("end", resolve));

  test("a transaction whose BEGIN loses its connection gives its pool slot back", async () => {
    const { pool, close } = await fakePostgres();
    try {
      const db = drizzle(pool);
      // drizzle awaits BEGIN before the try/finally that releases the client,
      // so nothing in it hands back a client whose BEGIN failed.
      for (let attempt = 0; attempt < 2; attempt++) {
        const failure = await db
          .transaction(async () => {})
          .catch((error: unknown) => error);
        expect(isConnectionFailure((failure as Error).cause)).toBe(true);
      }
      // Both slots went to dead clients; a pool that still counts them is
      // full, and this checkout would wait out connectMs and fail.
      const client = await pool.connect();
      client.release();
      expect(pool.totalCount).toBe(1);
      expect(pool.idleCount).toBe(1);
    } finally {
      close();
    }
  });

  test("an idle client whose connection ends is removed by the pool, as before", async () => {
    const { pool, seen, dropConnections, close } = await fakePostgres();
    try {
      const client = await pool.connect();
      client.release();
      expect(pool.idleCount).toBe(1);
      const gone = ended(client);
      dropConnections();
      await gone;
      expect(pool.totalCount).toBe(0);
      // pg-pool's idle listener reported the drop; the client released no
      // checkout a second time.
      expect(seen).toEqual({ releases: 1, drops: 1 });
    } finally {
      close();
    }
  });

  test("a connection that ends and then times out under one holder is handed back once", async () => {
    const { pool, seen, dropConnections, close } = await fakePostgres();
    try {
      const client = await pool.connect();
      const gone = ended(client);
      dropConnections();
      await gone;
      expect(seen.releases).toBe(1);
      expect(pool.totalCount).toBe(0);
      // What the holder's next statement meets: a failure the API answers
      // with a retryable 503, and no client (it carries the password).
      const failure = await client
        .query("SELECT 1")
        .catch((error: unknown) => error);
      expect(isConnectionFailure(failure)).toBe(true);
      expect(Object.keys(failure as object)).not.toContain("client");
      // The holder carries on: a later statement meets an expired deadline,
      // which evicts, and then it releases. pg-pool throws on a second
      // release of one checkout.
      const deadline = new RequestDeadline(performance.now() + 60_000);
      deadline.expire();
      await expect(
        runWithDeadline(deadline, () => client.query("SELECT 1")),
      ).rejects.toBeInstanceOf(RequestDeadlineExceededError);
      client.release();
      expect(seen.releases).toBe(1);
      expect(pool.totalCount).toBe(0);
    } finally {
      close();
    }
  });
});

describe("request deadline", () => {
  test("an expiry that fires before the deadline's instant leaves no budget", async () => {
    // As if the expiry timer fired early against performance.now().
    const deadline = new RequestDeadline(performance.now() + 60_000);
    expect(deadline.remainingMs()).toBeGreaterThan(0);
    deadline.expire();
    expect(deadline.remainingMs()).toBeLessThanOrEqual(0);

    const client = new EvictOnReadTimeoutClient();
    let evicted = 0;
    (client as unknown as { evict: () => void }).evict = () => {
      evicted += 1;
    };
    // The abandoned handler's next statement fails instead of running.
    await expect(
      runWithDeadline(deadline, () => client.query("SELECT 1")),
    ).rejects.toBeInstanceOf(RequestDeadlineExceededError);
    expect(evicted).toBe(1);
  });
});

describe("database host resolution", () => {
  const dial = (socket: Socket, port: number, host: string) =>
    new Promise<string>((resolve, reject) => {
      socket.once("connect", () => {
        resolve(socket.remoteAddress ?? "");
        socket.destroy();
      });
      socket.once("error", reject);
      // The call pg's Connection makes.
      socket.connect(port, host);
    });

  test("every connect asks the resolver again, so a moved database is found", async () => {
    const server = createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as { port: number };
    const answers: Array<() => ReturnType<typeof Bun.dns.lookup>> = [
      async () => [{ address: "127.0.0.1", family: 4, ttl: 600 }],
      // Stopped: the name is gone for a while.
      async () => {
        throw Object.assign(new Error("getaddrinfo ENOTFOUND"), {
          code: "DNS_ENOTFOUND",
        });
      },
      async () => [{ address: "127.0.0.1", family: 4, ttl: 600 }],
    ];
    const lookup = spyOn(Bun.dns, "lookup").mockImplementation(
      () => (answers.shift() ?? (async () => []))() as never,
    );
    try {
      const config = enforcedConfig(url, JOB_POOL_TIMEOUTS, "job");
      const connect = () => dial(config.stream?.() as Socket, port, "postgres");

      expect(await connect()).toBe("127.0.0.1");
      const down = await connect().catch((error: unknown) => error);
      expect(down).toMatchObject({ code: "ENOTFOUND" });
      expect(isConnectionFailure(down)).toBe(true);
      expect(await connect()).toBe("127.0.0.1");

      // A TTL of 600s did not keep the first answer: the libc resolver was
      // asked on each of the three connects.
      expect(lookup.mock.calls).toHaveLength(3);
      for (const [hostname, options] of lookup.mock.calls) {
        expect(hostname).toBe("postgres");
        expect(options).toMatchObject({ backend: "libc" });
      }
    } finally {
      lookup.mockRestore();
      server.close();
    }
  });

  test.each(["ENOTFOUND", "EAI_AGAIN", "ETIMEOUT", "ESERVFAIL"])(
    "a %s lookup failure is a lost connection",
    (code) => {
      expect(
        isConnectionFailure(Object.assign(new Error("lookup"), { code })),
      ).toBe(true);
    },
  );

  test("a failed lookup is a lost connection whatever code the resolver gives it", () => {
    // Bun's getaddrinfo on a node whose DNS is not up yet.
    const lookup = Object.assign(new Error("getaddrinfo ENOTIMP"), {
      code: "ENOTIMP",
      syscall: "getaddrinfo",
    });
    expect(isConnectionFailure(lookup)).toBe(true);
    expect(isConnectionFailure(new Error("some other failure"))).toBe(false);
    expect(isConnectionFailure(null)).toBe(false);
  });

  test("pg dials through that socket", () => {
    const client = new Client(enforcedConfig(url, JOB_POOL_TIMEOUTS, "job"));
    const { stream } = (
      client as unknown as { connection: { stream: unknown } }
    ).connection;
    expect(stream).toBeInstanceOf(LookupEveryTimeSocket);
  });
});

describe("the host the driver connects to", () => {
  const timeouts = { connectMs: 1_000, statementMs: 2_000, queryMs: 4_000 };

  test("a host query parameter is read over the URL's host, as the pool connects", () => {
    for (const [written, host] of [
      ["postgresql://user@postgres:5432/sessions", "postgres"],
      // No host in the URL, the parameter names it.
      ["postgresql://user@/sessions?host=postgres", "postgres"],
      // Another host in the URL: the parameter is where it connects.
      ["postgresql://user@other:5432/sessions?host=Postgres.", "Postgres."],
      ["postgresql://user@postgres/sessions?host=10.0.0.5", "10.0.0.5"],
      ["postgresql://user@[fd00::5]:5432/sessions", "[fd00::5]"],
      // The last of two is the one read.
      ["postgresql://user@x/sessions?host=a&host=b", "b"],
      // The parser reads text that is no URL against a base of its own.
      ["?host=other", "other"],
      [" /sessions?host=other", "other"],
      ["not a url", "base"],
      // A connection string in the parameters is parsed once more, over
      // the rest.
      [
        "postgresql://user@postgres/sessions?connectionString=" +
          encodeURIComponent("postgresql://user@other/sessions"),
        "other",
      ],
      [
        "postgresql://user@postgres/sessions?connectionString=" +
          encodeURIComponent("postgresql://user@other/sessions?host=10.0.0.5"),
        "10.0.0.5",
      ],
      [
        "postgresql://user@postgres/sessions?host=a&connectionString=" +
          encodeURIComponent("postgresql://user@other/sessions"),
        "other",
      ],
    ] as const) {
      expect([written, connectionHost(written)]).toEqual([written, host]);
      // Where the client the pool makes connects.
      const config = enforcedConfig(written, timeouts, "api");
      // pg keeps what it read on the client, untyped.
      const { connectionParameters } = new Client(config) as unknown as {
        connectionParameters: { host: string };
      };
      expect([written, connectionParameters.host]).toEqual([written, host]);
    }
  });

  test("a socket directory, no host and text that is no URL name none", () => {
    for (const written of [
      "postgresql:///sessions",
      "postgresql://user@/sessions?host=/var/run/postgresql",
      "postgresql://user@/sessions?host=%2Fvar%2Frun%2Fpostgresql",
      "postgresql://user@other/sessions?host=/var/run/postgresql",
      "postgres:5432",
      "postgresql://user@postgres/sessions?connectionString=" +
        encodeURIComponent(
          "postgresql://user@/sessions?host=/var/run/postgresql",
        ),
    ]) {
      expect([written, connectionHost(written)]).toEqual([written, null]);
    }
  });
});

describe("a connection string inside the connection string", () => {
  const timeouts = { connectMs: 1_000, statementMs: 2_000, queryMs: 4_000 };
  const nested = (
    inner: string,
    outer = "postgresql://user@postgres/sessions",
  ) =>
    `${outer}${outer.includes("?") ? "&" : "?"}connectionString=${encodeURIComponent(inner)}`;
  // What pg keeps on the client of what it read, untyped.
  const readBy = (config: object) =>
    (
      new Client(config) as unknown as {
        connectionParameters: Record<string, unknown>;
      }
    ).connectionParameters;

  test("cannot lift the limits the pool lays over the URL", () => {
    const written = nested(
      "postgresql://user@postgres/sessions?statement_timeout=0&query_timeout=0&idle_in_transaction_session_timeout=0&connect_timeout=0&connectionTimeoutMillis=0",
    );
    const config = enforcedConfig(written, timeouts, "api");
    expect(config).not.toHaveProperty("connectionString");
    expect(readBy(config)).toMatchObject({
      statement_timeout: 2_000,
      query_timeout: 4_000,
      idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_MS,
      connect_timeout: 1,
      application_name: "werft:api+moved-calls",
    });
  });

  test("the client a pool makes holds the limits, and a reader stays read only", () => {
    const pool = createEnforcedPool(
      nested(
        "postgresql://user@postgres/sessions?statement_timeout=0&query_timeout=0&max=500&options=" +
          encodeURIComponent("-c default_transaction_read_only=off"),
      ),
      createLogger(),
      "reader",
      timeouts,
      { readOnly: true, max: 3 },
    );
    try {
      expect(pool.options).not.toHaveProperty("connectionString");
      expect(pool.options.max).toBe(3);
      const read = readBy(pool.options);
      expect(read).toMatchObject({
        statement_timeout: 2_000,
        query_timeout: 4_000,
      });
      // The server takes the last of two settings of one option.
      expect(read.options).toBe(
        "-c default_transaction_read_only=off -c default_transaction_read_only=on",
      );
    } finally {
      void pool.end();
    }
  });

  test("is read once over the rest, as pg reads it", () => {
    const limits = [
      "statement_timeout",
      "query_timeout",
      "idle_in_transaction_session_timeout",
      "connect_timeout",
    ];
    for (const written of [
      nested(
        "postgresql://other:inner@db.internal:5433/elsewhere?application_name=inner&sslmode=disable",
      ),
      // No database and no user inside: pg takes neither from the URL around it.
      nested(
        "postgresql://db.internal",
        "postgresql://user:outer@postgres/sessions",
      ),
      nested(
        "postgresql://user@/sessions?host=/var/run/postgresql&client_encoding=LATIN1",
        "postgresql://user@postgres:5433/sessions?application_name=outer&options=-c%20geqo%3Doff",
      ),
      // One inside the one inside is never read.
      nested(
        nested(
          "postgresql://user@third/sessions?statement_timeout=0",
          "postgresql://user@second/sessions",
        ),
      ),
    ]) {
      // pg's own reading of the same text, limits and all.
      const byDriver = readBy(parseIntoClientConfig(written));
      const byPool = readBy(enforcedConfig(written, timeouts, "api"));
      for (const key of [
        "user",
        "database",
        "host",
        "port",
        "password",
        "options",
        "ssl",
        "client_encoding",
        "replication",
        "isDomainSocket",
        "lock_timeout",
        "fallback_application_name",
      ]) {
        expect([written, key, byPool[key]]).toEqual([
          written,
          key,
          byDriver[key],
        ]);
      }
      expect([written, byPool.application_name]).toEqual([
        written,
        `${byDriver.application_name ?? "werft:api"}+moved-calls`,
      ]);
      for (const key of limits) expect(byPool[key]).not.toBe("0");
      expect(byPool.statement_timeout).toBe(2_000);
      expect(byPool.query_timeout).toBe(4_000);
    }
  });
});

describe("the line in front of the pool", () => {
  // Opens connections that never answer a statement; the line only needs
  // clients to hand out and take back. A startup held back by `startupMs`
  // is a connection slow to open.
  const fakePostgres = async (
    max: number,
    { connectMs = 2_000, startupMs = 0 } = {},
  ) => {
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => sockets.delete(socket));
      socket.once("data", () => {
        setTimeout(() => socket.write(STARTUP_DONE), startupMs);
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as { port: number };
    const waits: number[] = [];
    const pool = createEnforcedPool(
      `postgresql://user@127.0.0.1:${port}/sessions`,
      createLogger(),
      "api",
      { connectMs, statementMs: 2_000, queryMs: 4_000 },
      { max, onWait: (ms) => waits.push(ms) },
    );
    return {
      pool,
      waits,
      close: () => {
        if (!pool.ending) void pool.end();
        for (const socket of sockets) socket.destroy();
        server.close();
      },
    };
  };
  const settled = (checkout: Promise<PoolClient>) =>
    checkout.then(
      (client) => ({ client, error: null }),
      (error: unknown) => ({ client: null, error }),
    );
  // A checkout whose outcome can be asked for once every reaction already
  // queued has run.
  const watched = (checkout: Promise<PoolClient>) => {
    const watch = {
      done: false,
      result: settled(checkout).then((result) => {
        watch.done = true;
        return result;
      }),
    };
    return watch;
  };
  const drain = async () => {
    for (let turn = 0; turn < 50; turn++) await Promise.resolve();
  };

  test("a line longer than the connect timeout gets its turn, every one of it, while it moves", async () => {
    const { pool, waits, close } = await fakePostgres(2, { connectMs: 300 });
    try {
      // Ten holders of 100 ms each through two connections: the last one
      // waits about 400 ms, past the 300 ms pg-pool would have allowed.
      const started = performance.now();
      const results = await Promise.all(
        Array.from({ length: 10 }, async () => {
          const client = await pool.connect();
          await Bun.sleep(100);
          client.release();
        }).map((work) =>
          work.then(
            () => null,
            (error: unknown) => error,
          ),
        ),
      );
      expect(results).toEqual(Array.from({ length: 10 }, () => null));
      expect(performance.now() - started).toBeGreaterThan(300);
      expect(pool.totalCount).toBe(2);
      // Each is told once: the two that found a connection free, then the line.
      expect(waits).toHaveLength(10);
      expect(waits.slice(0, 2)).toEqual([0, 0]);
      expect(Math.min(...waits.slice(2))).toBeGreaterThan(50);
      expect(Math.max(...waits)).toBeGreaterThan(300);
    } finally {
      close();
    }
  });

  test("a line that lets nobody in for 5 seconds gives up on every waiter, and not a millisecond sooner", async () => {
    const { pool, waits, close } = await fakePostgres(1);
    const holder = await pool.connect();
    jest.useFakeTimers();
    try {
      const first = watched(pool.connect());
      const second = watched(pool.connect());
      expect(pool.waitingCount).toBe(2);
      jest.advanceTimersByTime(4_999);
      await drain();
      expect([first.done, second.done]).toEqual([false, false]);
      jest.advanceTimersByTime(1);
      await drain();
      expect([first.done, second.done]).toEqual([true, true]);
      for (const result of [await first.result, await second.result]) {
        expect(result.error).toBeInstanceOf(ConnectionLineStalledError);
        expect(isConnectionFailure(result.error)).toBe(true);
      }
      expect(pool.waitingCount).toBe(0);
      // The holder's, and one each for the two that gave up.
      expect(waits).toHaveLength(3);
      expect(LINE_STALL_MS).toBe(5_000);
    } finally {
      jest.useRealTimers();
      holder.release();
      close();
    }
  });

  test("the 5 seconds start again each time the line moves", async () => {
    const { pool, close } = await fakePostgres(1);
    const holder = await pool.connect();
    jest.useFakeTimers();
    try {
      const first = settled(pool.connect());
      const second = watched(pool.connect());
      jest.advanceTimersByTime(4_000);
      holder.release();
      const admitted = await first;
      expect(admitted.error).toBeNull();
      // The second has waited 8.999 s, but the line moved 4.999 s ago.
      jest.advanceTimersByTime(4_999);
      await drain();
      expect(second.done).toBe(false);
      jest.advanceTimersByTime(1);
      await drain();
      expect(second.done).toBe(true);
      expect((await second.result).error).toBeInstanceOf(
        ConnectionLineStalledError,
      );
      admitted.client?.release();
    } finally {
      jest.useRealTimers();
      close();
    }
  });

  test("behind fifty of the rest, what finishes work goes next, then what a person waits on, and each rank in order of arrival", async () => {
    const { pool, close } = await fakePostgres(1);
    try {
      const holder = await pool.connect();
      const order: string[] = [];
      const take = (rank: LineRank, name: string) =>
        runWithLineRank(rank, () => pool.connect()).then((client) => {
          order.push(name);
          client.release();
        });
      const lined = [
        ...Array.from({ length: 50 }, (_, i) => take("other", `other-${i}`)),
        take("person", "person-0"),
        take("finishing", "finishing-0"),
        take("person", "person-1"),
        take("finishing", "finishing-1"),
      ];
      expect(pool.waitingCount).toBe(54);
      holder.release();
      await Promise.all(lined);
      expect(order).toEqual([
        "finishing-0",
        "finishing-1",
        "person-0",
        "person-1",
        ...Array.from({ length: 50 }, (_, i) => `other-${i}`),
      ]);
    } finally {
      close();
    }
  });

  test("the line's order is rank first, then when each is read to have lined up", () => {
    const at = (rank: LineRank, since: number) => ({ rank, since });
    // Read at a fixed time, so no one of the rest has waited past the stall
    // and the order does not depend on how long this process has been running.
    const now = 10_000;
    const goesFirst = (a: LinePlace, b: LinePlace) =>
      goesFirstInLine(a, b, now);
    // A higher rank goes first however much later it lined up.
    expect(goesFirst(at("finishing", 9_000), at("person", 5_000))).toBe(true);
    expect(goesFirst(at("person", 9_000), at("other", 5_000))).toBe(true);
    expect(goesFirst(at("other", 5_000), at("person", 9_000))).toBe(false);
    // Within a rank, the earlier time goes first, wherever it stands.
    expect(goesFirst(at("other", 5_001), at("other", 5_002))).toBe(true);
    expect(goesFirst(at("other", 5_002), at("other", 5_001))).toBe(false);
    // Neither of two equal places goes ahead: arrival decides.
    expect(goesFirst(at("person", 5_005), at("person", 5_005))).toBe(false);
  });

  test("one of the rest behind people who keep the line moving goes ahead of them once it has waited past 5 seconds, and not a millisecond sooner", async () => {
    const { pool, close } = await fakePostgres(1);
    let current = await pool.connect();
    jest.useFakeTimers();
    try {
      const other = watched(runWithLineRank("other", () => pool.connect()));
      // Which of the two the freed client went to; the other keeps waiting.
      const letIn = (person: ReturnType<typeof watched>) =>
        Promise.race([
          person.result.then(() => "person"),
          other.result.then(() => "other"),
        ]);
      // A person lines up each second and is let in ahead of it, through 5 s.
      for (let second = 1; second <= 5; second++) {
        const person = watched(runWithLineRank("person", () => pool.connect()));
        jest.advanceTimersByTime(1_000);
        current.release();
        expect(await letIn(person)).toBe("person");
        const admitted = await person.result;
        expect(admitted.error).toBeNull();
        current = admitted.client as PoolClient;
      }
      const person = watched(runWithLineRank("person", () => pool.connect()));
      jest.advanceTimersByTime(1);
      current.release();
      expect(await letIn(person)).toBe("other");
      const aged = await other.result;
      expect(aged.error).toBeNull();
      await drain();
      expect(person.done).toBe(false);
      aged.client?.release();
      const last = await person.result;
      expect(last.error).toBeNull();
      last.client?.release();
    } finally {
      jest.useRealTimers();
      close();
    }
  });

  test("one of the rest moved up stands among people by when it arrived: behind the person before it, ahead of the one after", async () => {
    const { pool, close } = await fakePostgres(1);
    let current = await pool.connect();
    jest.useFakeTimers();
    try {
      const order: string[] = [];
      const passThrough = (rank: LineRank, name: string) =>
        runWithLineRank(rank, () => pool.connect()).then((client) => {
          order.push(name);
          client.release();
        });
      const before = passThrough("person", "person-before");
      jest.advanceTimersByTime(1);
      const other = passThrough("other", "other");
      // Work that finishes what is running keeps the line moving past 5 s.
      for (let second = 1; second <= 6; second++) {
        const finishing = runWithLineRank("finishing", () => pool.connect());
        jest.advanceTimersByTime(1_000);
        current.release();
        current = await finishing;
      }
      const after = passThrough("person", "person-after");
      current.release();
      await Promise.all([before, other, after]);
      expect(order).toEqual(["person-before", "other", "person-after"]);
    } finally {
      jest.useRealTimers();
      close();
    }
  });

  test("waiters joining a stalled line do not move its 5 seconds", async () => {
    const { pool, close } = await fakePostgres(1);
    const holder = await pool.connect();
    jest.useFakeTimers();
    try {
      const waiters = [watched(pool.connect())];
      for (let joined = 0; joined < 3; joined++) {
        jest.advanceTimersByTime(1_500);
        waiters.push(watched(pool.connect()));
      }
      // 4.5 s in, with the newest waiter only just in.
      jest.advanceTimersByTime(499);
      await drain();
      expect(waiters.map((waiter) => waiter.done)).toEqual([
        false,
        false,
        false,
        false,
      ]);
      jest.advanceTimersByTime(1);
      await drain();
      expect(waiters.map((waiter) => waiter.done)).toEqual([
        true,
        true,
        true,
        true,
      ]);
      for (const waiter of waiters) {
        expect((await waiter.result).error).toBeInstanceOf(
          ConnectionLineStalledError,
        );
      }
    } finally {
      jest.useRealTimers();
      holder.release();
      close();
    }
  });

  test("one of the rest moved up goes ahead of a person who lined up after it but before it had waited 5 seconds", async () => {
    const { pool, close } = await fakePostgres(1);
    let current = await pool.connect();
    jest.useFakeTimers();
    try {
      const order: string[] = [];
      const passThrough = (rank: LineRank, name: string) =>
        runWithLineRank(rank, () => pool.connect()).then((client) => {
          order.push(name);
          client.release();
        });
      const other = passThrough("other", "other");
      let person: Promise<void> | undefined;
      // Work that finishes what is running keeps the line moving for 6 s; the
      // person lines up at 3 s, when the one of the rest has not yet waited 5.
      for (let second = 0; second < 6; second++) {
        if (second === 3) person = passThrough("person", "person");
        const finishing = runWithLineRank("finishing", () => pool.connect());
        jest.advanceTimersByTime(1_000);
        current.release();
        current = await finishing;
      }
      current.release();
      await Promise.all([other, person]);
      expect(order).toEqual(["other", "person"]);
    } finally {
      jest.useRealTimers();
      close();
    }
  });

  test("a checkout outside any request lines up with the rest", async () => {
    const { pool, close } = await fakePostgres(1);
    try {
      const holder = await pool.connect();
      const order: string[] = [];
      const lined = [
        pool.connect().then((client) => {
          order.push("unranked");
          client.release();
        }),
        runWithLineRank("other", () => pool.connect()).then((client) => {
          order.push("other");
          client.release();
        }),
        runWithLineRank("person", () => pool.connect()).then((client) => {
          order.push("person");
          client.release();
        }),
      ];
      holder.release();
      await Promise.all(lined);
      expect(order).toEqual(["person", "unranked", "other"]);
    } finally {
      close();
    }
  });

  test("a client that already hung up does not take a place in the line", async () => {
    const { pool, close } = await fakePostgres(1);
    try {
      const holder = await pool.connect();
      const hungUp = new AbortController();
      hungUp.abort();
      const gone = watched(
        runWithRequestSignal(hungUp.signal, () => pool.connect()),
      );
      await drain();
      expect(gone.done).toBe(true);
      expect((await gone.result).error).toBeInstanceOf(
        RequestDeadlineExceededError,
      );
      expect(pool.waitingCount).toBe(0);
      holder.release();
    } finally {
      close();
    }
  });

  test("a client that already hung up still gets a free connection", async () => {
    const { pool, close } = await fakePostgres(1);
    try {
      const hungUp = new AbortController();
      hungUp.abort();
      const got = await settled(
        runWithRequestSignal(hungUp.signal, () => pool.connect()),
      );
      expect(got.error).toBeNull();
      expect(pool.waitingCount).toBe(0);
      got.client?.release();
    } finally {
      close();
    }
  });

  test("a waiter whose deadline passes leaves the line, and the client goes to the one behind it", async () => {
    const { pool, close } = await fakePostgres(1);
    try {
      const holder = await pool.connect();
      const late = settled(
        runWithDeadline(new RequestDeadline(performance.now() + 50), () =>
          pool.connect(),
        ),
      );
      const behind = settled(pool.connect());
      expect((await late).error).toBeInstanceOf(RequestDeadlineExceededError);
      expect(pool.waitingCount).toBe(1);
      holder.release();
      const next = await behind;
      expect(next.error).toBeNull();
      next.client?.release();
      expect(pool.totalCount).toBe(1);
    } finally {
      close();
    }
  });

  test("a request that answers without its handler takes its waiter out of the line at once", async () => {
    const { pool, close } = await fakePostgres(1);
    try {
      const holder = await pool.connect();
      const deadline = new RequestDeadline(performance.now() + 60_000);
      const waiting = settled(runWithDeadline(deadline, () => pool.connect()));
      expect(pool.waitingCount).toBe(1);
      deadline.expire();
      expect((await waiting).error).toBeInstanceOf(
        RequestDeadlineExceededError,
      );
      expect(pool.waitingCount).toBe(0);
      holder.release();
    } finally {
      close();
    }
  });

  test("a waiter whose client hangs up leaves the line at once and gets no connection; the one behind it does", async () => {
    const { pool, close } = await fakePostgres(1);
    try {
      const holder = await pool.connect();
      const hangUp = new AbortController();
      const gone = watched(
        runWithRequestSignal(hangUp.signal, () => pool.connect()),
      );
      const behind = watched(pool.connect());
      expect(pool.waitingCount).toBe(2);
      hangUp.abort();
      await drain();
      expect(gone.done).toBe(true);
      const refused = await gone.result;
      expect(refused.client).toBeNull();
      expect(refused.error).toBeInstanceOf(RequestDeadlineExceededError);
      expect(pool.waitingCount).toBe(1);
      holder.release();
      const next = await behind.result;
      expect(next.error).toBeNull();
      expect(pool.waitingCount).toBe(0);
      expect(pool.totalCount).toBe(1);
      next.client?.release();
    } finally {
      close();
    }
  });

  test("a line still waiting when the pool ends is turned away at once, and the end waits only on the clients out", async () => {
    const { pool, close } = await fakePostgres(1);
    try {
      const holder = await pool.connect();
      const waiting = watched(pool.connect());
      const ended = pool.end();
      await drain();
      expect(waiting.done).toBe(true);
      const { error } = await waiting.result;
      expect(error).toBeInstanceOf(ConnectionLineStalledError);
      expect(isConnectionFailure(error)).toBe(true);
      expect(pool.waitingCount).toBe(0);
      // A checkout asked for after the end is turned away the same way,
      // not lined up behind the holder for the 5 seconds.
      const after = watched(pool.connect());
      await drain();
      expect(after.done).toBe(true);
      expect((await after.result).error).toBeInstanceOf(
        ConnectionLineStalledError,
      );
      holder.release();
      await ended;
    } finally {
      close();
    }
  });

  test("a connection that fails to open gives its place back", async () => {
    const closed = createServer();
    await new Promise<void>((resolve) =>
      closed.listen(0, "127.0.0.1", resolve),
    );
    const { port } = closed.address() as { port: number };
    await new Promise((resolve) => closed.close(resolve));
    const pool = createEnforcedPool(
      `postgresql://user@127.0.0.1:${port}/sessions`,
      createLogger(),
      "api",
      { connectMs: 1_000, statementMs: 2_000, queryMs: 4_000 },
      { max: 1 },
    );
    try {
      const started = performance.now();
      const failures = await Promise.all(
        Array.from({ length: 3 }, () => settled(pool.connect())),
      );
      for (const { error } of failures) {
        expect(connectionFailureKind(error)).toBe("connection_lost");
      }
      expect(performance.now() - started).toBeLessThan(LINE_STALL_MS);
    } finally {
      void pool.end();
    }
  });

  test("a client that opens after its waiter's deadline goes back to the pool and frees the place", async () => {
    const { pool, close } = await fakePostgres(1, { startupMs: 200 });
    try {
      const late = await settled(
        runWithDeadline(new RequestDeadline(performance.now() + 50), () =>
          pool.connect(),
        ),
      );
      expect(late.error).toBeInstanceOf(RequestDeadlineExceededError);
      await Bun.sleep(300);
      expect(pool.idleCount).toBe(1);
      const next = await settled(pool.connect());
      expect(next.error).toBeNull();
      expect(pool.waitingCount).toBe(0);
      next.client?.release();
    } finally {
      close();
    }
  });
});
