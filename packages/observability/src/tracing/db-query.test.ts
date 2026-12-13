import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";

import { queryText, traceQueries } from "./db-query.ts";
import { DB_OPERATIONS, DB_SYSTEM } from "./names.ts";
import {
  runWithSpanContext,
  type SpanAttributeValue,
  type SpanContext,
  type Tracer,
} from "./tracer.ts";

type Drawn = {
  name: string;
  kind: string | undefined;
  attributes: Record<string, SpanAttributeValue>;
  error?: string;
  ended: boolean;
};

function recording() {
  const spans: Drawn[] = [];
  const tracer: Tracer = {
    startSpan(name, options) {
      const drawn: Drawn = {
        name,
        kind: options.kind,
        attributes: { ...options.attributes },
        ended: false,
      };
      spans.push(drawn);
      return {
        context: {
          traceId: "1".repeat(32),
          spanId: "2".repeat(16),
          sampled: true,
        },
        setAttribute: (key, value) => {
          drawn.attributes[key] = value;
        },
        setError: (message) => {
          drawn.error = message;
        },
        end: () => {
          drawn.ended = true;
        },
      };
    },
    withSpan: () => {
      throw new Error("not used");
    },
  };
  return { spans, tracer };
}

const PARENT: SpanContext = {
  traceId: "a".repeat(32),
  spanId: "b".repeat(16),
  sampled: true,
};

// A pg-shaped client: callback form when the last argument is a function,
// a promise otherwise, failing with `failWith` when given.
class FakeClient {
  readonly calls: unknown[][] = [];
  constructor(private readonly failWith?: unknown) {}
  query(...args: unknown[]): unknown {
    this.calls.push(args);
    const last = args[args.length - 1];
    if (typeof last === "function") {
      queueMicrotask(() => last(this.failWith, { rows: [] }));
      return undefined;
    }
    return this.failWith === undefined
      ? Promise.resolve({ rows: [] })
      : Promise.reject(this.failWith);
  }
}

function tracedPool(tracer: Tracer, failWith?: unknown) {
  const pool = traceQueries(new EventEmitter(), tracer);
  const client = new FakeClient(failWith);
  pool.emit("connect", client);
  return client;
}

function secretLooking(): string {
  return `sk-${randomBytes(24).toString("hex")}`;
}

describe("traceQueries", () => {
  test("one CLIENT span per statement under the active span, for a promise and a callback alike", async () => {
    const { spans, tracer } = recording();
    const client = tracedPool(tracer);
    await runWithSpanContext(PARENT, async () => {
      await client.query({
        text: "select id from turns where id = $1",
        values: [1],
      });
      await new Promise((done) =>
        client.query("UPDATE turns SET status = $1", ["done"], done),
      );
    });
    expect(spans).toEqual([
      {
        name: "SELECT",
        kind: "client",
        attributes: {
          "db.system.name": "postgresql",
          "db.query.text": "select id from turns where id = $1",
          "db.operation.name": "SELECT",
        },
        ended: true,
      },
      {
        name: "UPDATE",
        kind: "client",
        attributes: {
          "db.system.name": "postgresql",
          "db.query.text": "UPDATE turns SET status = $1",
          "db.operation.name": "UPDATE",
        },
        ended: true,
      },
    ]);
  });

  test("a parameter value never reaches the span, and pg still gets it", async () => {
    const { spans, tracer } = recording();
    const client = tracedPool(tracer);
    const secret = secretLooking();
    await runWithSpanContext(PARENT, async () => {
      await client.query({
        text: "insert into credentials (owner, value) values ($1, $2)",
        values: ["owner", secret],
      });
      await new Promise((done) =>
        client.query("select $1::text as v", [secret], done),
      );
    });
    expect(spans).toHaveLength(2);
    const shown = JSON.stringify(spans);
    expect(shown.includes(secret)).toBe(false);
    expect(JSON.stringify(client.calls).includes(secret)).toBe(true);
  });

  test("a constant written into the statement is shown as ?", async () => {
    const { spans, tracer } = recording();
    const client = tracedPool(tracer);
    const secret = secretLooking();
    await runWithSpanContext(PARENT, () =>
      client.query(
        `select '${secret}' as a, $tag$${secret}$tag$ as b, $1 as c`,
      ),
    );
    expect(spans[0]?.attributes["db.query.text"]).toBe(
      "select ? as a, ? as b, $1 as c",
    );
    expect(JSON.stringify(spans).includes(secret)).toBe(false);
  });

  test("draws nothing outside a span, and runs the same statement", async () => {
    const { spans, tracer } = recording();
    const client = tracedPool(tracer);
    await client.query("SELECT 1");
    expect(spans).toEqual([]);
    expect(client.calls).toEqual([["SELECT 1"]]);
  });

  test("a cursor or stream is left to pg untouched", async () => {
    const { spans, tracer } = recording();
    const client = tracedPool(tracer);
    const cursor = { text: "SELECT 1", submit: () => {} };
    await runWithSpanContext(PARENT, () => client.query(cursor));
    expect(spans).toEqual([]);
    expect(client.calls[0]?.[0]).toBe(cursor);
  });

  test("a statement outside the known operations is named after the system", async () => {
    const { spans, tracer } = recording();
    const client = tracedPool(tracer);
    await runWithSpanContext(PARENT, () => client.query("VACUUM turns"));
    expect(spans[0]?.name).toBe(DB_SYSTEM);
    expect(spans[0]?.attributes["db.operation.name"]).toBeUndefined();
  });

  test("a failed statement is marked with its SQLSTATE, never its message", async () => {
    const { spans, tracer } = recording();
    const secret = secretLooking();
    const failure = Object.assign(
      new Error(`duplicate key value (value)=(${secret})`),
      { code: "23505" },
    );
    const client = tracedPool(tracer, failure);
    await expect(
      runWithSpanContext(PARENT, () =>
        client.query("INSERT INTO t VALUES ($1)"),
      ),
    ).rejects.toBe(failure);
    await runWithSpanContext(
      PARENT,
      () =>
        new Promise((done) =>
          client.query("INSERT INTO t VALUES ($1)", [secret], done),
        ),
    );
    for (const span of spans) {
      expect(span.attributes["error.type"]).toBe("23505");
      expect(span.error).toBe("23505");
      expect(span.ended).toBe(true);
    }
    expect(JSON.stringify(spans).includes(secret)).toBe(false);
  });

  test("an error with no SQLSTATE is marked with its class", async () => {
    const { spans, tracer } = recording();
    const client = tracedPool(tracer, new TypeError("Connection terminated"));
    await expect(
      runWithSpanContext(PARENT, () => client.query("SELECT 1")),
    ).rejects.toThrow(TypeError);
    expect(spans[0]?.attributes["error.type"]).toBe("TypeError");
  });
});

describe("queryText", () => {
  test("a doubled quote stays inside its literal", () => {
    expect(queryText("select 'it''s' as a, b")).toBe("select ? as a, b");
  });

  test("goes through the log's redaction", () => {
    expect(queryText(`select 1 -- Bearer ${secretLooking()}`)).toBe(
      "select 1 -- Bearer [REDACTED]",
    );
  });
});

test("database span names are the convention's operation words", () => {
  expect(DB_SYSTEM).toBe("postgresql");
  expect([...DB_OPERATIONS]).toEqual([
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "WITH",
    "BEGIN",
    "COMMIT",
    "ROLLBACK",
    "SAVEPOINT",
    "RELEASE",
    "SET",
    "LOCK",
  ]);
});
