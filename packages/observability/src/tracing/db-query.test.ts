import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";

import {
  countQueries,
  QUERY_TEXT_LENGTH,
  queryText,
  traceQueries,
} from "./db-query.ts";
import { DB_OPERATIONS, DB_SYSTEM } from "./names.ts";
import {
  runWithSpanContext,
  type Span,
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
  parent?: SpanContext | "root" | undefined;
  startTime?: number | undefined;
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
        parent: options.parent,
        startTime: options.startTime,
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
  constructor(
    private readonly failWith?: unknown,
    private readonly delayMs = 0,
  ) {}
  query(...args: unknown[]): unknown {
    this.calls.push(args);
    const last = args[args.length - 1];
    if (typeof last === "function") {
      setTimeout(() => last(this.failWith, { rows: [] }), this.delayMs);
      return undefined;
    }
    return Bun.sleep(this.delayMs).then(() =>
      this.failWith === undefined
        ? { rows: [] }
        : Promise.reject(this.failWith),
    );
  }
}

function tracedPool(tracer: Tracer, failWith?: unknown, delayMs = 0) {
  const pool = traceQueries(new EventEmitter(), tracer);
  const client = new FakeClient(failWith, delayMs);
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

  test("BEGIN and COMMIT draw no span; ROLLBACK and the statements between do", async () => {
    const { spans, tracer } = recording();
    const client = tracedPool(tracer);
    await runWithSpanContext(PARENT, async () => {
      await client.query("BEGIN");
      await client.query("SELECT 1");
      await client.query("commit");
      await client.query("ROLLBACK");
    });
    expect(spans.map((span) => span.name)).toEqual(["SELECT", "ROLLBACK"]);
    expect(client.calls).toEqual([
      ["BEGIN"],
      ["SELECT 1"],
      ["commit"],
      ["ROLLBACK"],
    ]);
  });

  test("a failed COMMIT draws its span, with the error status, error.type, its parent and its start", async () => {
    const { spans, tracer } = recording();
    const failure = Object.assign(new Error("could not serialize"), {
      code: "40001",
    });
    const client = tracedPool(tracer, failure, 50);
    const before = Date.now();
    await expect(
      runWithSpanContext(PARENT, () => client.query("COMMIT")),
    ).rejects.toBe(failure);
    expect(spans).toHaveLength(1);
    const [span] = spans as [Drawn];
    expect(span).toMatchObject({
      name: "COMMIT",
      kind: "client",
      error: "40001",
      ended: true,
      parent: PARENT,
    });
    expect(span.attributes["error.type"]).toBe("40001");
    expect(span.startTime).toBeGreaterThanOrEqual(before);
    expect(span.startTime).toBeLessThan(before + 25);
  });
});

function recordedSpan() {
  const attributes: Record<string, SpanAttributeValue> = {};
  const span: Span = {
    context: PARENT,
    setAttribute: (key, value) => {
      attributes[key] = value;
    },
    setError: () => {},
    end: () => {},
  };
  return { span, attributes };
}

describe("countQueries", () => {
  test("statements under it draw no span and are summed onto the request span", async () => {
    const { spans, tracer } = recording();
    const client = tracedPool(tracer, undefined, 20);
    const request = recordedSpan();
    await runWithSpanContext(PARENT, () =>
      countQueries(request.span, async () => {
        await client.query("BEGIN");
        await client.query("SELECT 1");
        await new Promise((done) =>
          client.query("UPDATE t SET a = $1", [1], done),
        );
        await client.query("COMMIT");
      }),
    );
    expect(spans).toEqual([]);
    expect(request.attributes["werft.db.query_count"]).toBe(4);
    expect(request.attributes["werft.db.duration_ms"]).toBeGreaterThanOrEqual(
      70,
    );
    expect(Object.keys(request.attributes).sort()).toEqual([
      "werft.db.duration_ms",
      "werft.db.query_count",
    ]);
  });

  test("a request with no statement says zero", async () => {
    const request = recordedSpan();
    await countQueries(request.span, async () => {});
    expect(request.attributes).toEqual({
      "werft.db.query_count": 0,
      "werft.db.duration_ms": 0,
    });
  });

  test("a failed statement under it still draws its own span with the error status and error.type, and is counted", async () => {
    const { spans, tracer } = recording();
    const secret = secretLooking();
    const failure = Object.assign(new Error(`(value)=(${secret})`), {
      code: "23505",
    });
    const client = tracedPool(tracer, failure);
    const request = recordedSpan();
    await runWithSpanContext(PARENT, () =>
      countQueries(request.span, async () => {
        await Promise.resolve(
          client.query({ text: "INSERT INTO t VALUES ($1)", values: [secret] }),
        ).catch(() => undefined);
        await new Promise((done) =>
          client.query("UPDATE t SET a = $1", [secret], done),
        );
      }),
    );
    expect(spans).toHaveLength(2);
    expect(spans.map((span) => span.name)).toEqual(["INSERT", "UPDATE"]);
    for (const span of spans) {
      expect(span).toMatchObject({
        kind: "client",
        error: "23505",
        ended: true,
        parent: PARENT,
      });
      expect(span.attributes["error.type"]).toBe("23505");
    }
    expect(spans[0]?.attributes["db.query.text"]).toBe(
      "INSERT INTO t VALUES ($1)",
    );
    expect(request.attributes["werft.db.query_count"]).toBe(2);
    expect(JSON.stringify(spans).includes(secret)).toBe(false);
  });

  test("the request span still gets its sums when the work throws", async () => {
    const request = recordedSpan();
    const thrown = new Error("handler failed");
    await expect(
      countQueries(request.span, async () => {
        throw thrown;
      }),
    ).rejects.toBe(thrown);
    expect(request.attributes["werft.db.query_count"]).toBe(0);
  });

  test("statements outside it draw their spans again", async () => {
    const { spans, tracer } = recording();
    const client = tracedPool(tracer);
    await runWithSpanContext(PARENT, async () => {
      await countQueries(recordedSpan().span, async () => {
        await client.query("SELECT 1");
      });
      await client.query("SELECT 2");
    });
    expect(spans.map((span) => span.attributes["db.query.text"])).toEqual([
      "SELECT 2",
    ]);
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

  test("an unclosed quote is shown as ? to the end", () => {
    const secret = secretLooking();
    expect(queryText(`select $1, '${secret}`)).toBe("select $1, ?");
  });

  test("a statement within the length is kept whole, placeholders and all", () => {
    const sql = `select a from t where b = $1 and c = $2${" ".repeat(
      QUERY_TEXT_LENGTH - 39,
    )}`;
    expect(sql).toHaveLength(QUERY_TEXT_LENGTH);
    expect(queryText(sql)).toBe(sql);
  });

  test("a longer statement is cut to the length, with its placeholders and no constant either side of the cut", () => {
    const columns = Array.from({ length: 30 }, (_, i) => `"c${i}"`).join(", ");
    const head = `insert into t (${columns}) values ($1, '`;
    const secrets = [secretLooking(), secretLooking(), secretLooking()];
    // The first constant opens before the cut and closes after it; the
    // others lie wholly past it.
    const sql = `${head}${secrets[0]}', $$${secrets[1]}$$, '${secrets[2]}') returning ${columns}`;
    expect(head.length).toBeLessThan(QUERY_TEXT_LENGTH);
    expect(head.length + 2 + (secrets[0]?.length ?? 0)).toBeGreaterThan(
      QUERY_TEXT_LENGTH,
    );

    const whole = sql.replace(/'[^']*'|\$\$[^$]*\$\$/g, "?");
    const shown = queryText(sql);
    expect(shown).toHaveLength(QUERY_TEXT_LENGTH);
    expect(shown).toBe(`${whole.slice(0, QUERY_TEXT_LENGTH - 1)}…`);
    expect(shown).toContain("$1");
    for (const secret of secrets) {
      for (const part of [secret, secret.slice(0, 8), secret.slice(-8)]) {
        expect(shown.includes(part)).toBe(false);
      }
    }
  });

  test("a long statement's parameter values reach pg but never the cut span", async () => {
    const { spans, tracer } = recording();
    const client = tracedPool(tracer);
    const secrets = Array.from({ length: 60 }, secretLooking);
    const sql = `insert into t values (${secrets.map((_, i) => `$${i + 1}`).join(", ")})`;
    expect(sql.length).toBeGreaterThan(QUERY_TEXT_LENGTH);
    await runWithSpanContext(PARENT, () =>
      client.query({ text: sql, values: secrets }),
    );
    const shown = spans[0]?.attributes["db.query.text"];
    expect(shown).toBe(`${sql.slice(0, QUERY_TEXT_LENGTH - 1)}…`);
    const drawn = JSON.stringify(spans);
    for (const secret of secrets) expect(drawn.includes(secret)).toBe(false);
    expect(JSON.stringify(client.calls).includes(secrets[59] ?? "")).toBe(true);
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
