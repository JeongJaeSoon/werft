import { AsyncLocalStorage } from "node:async_hooks";

import { sanitizeText } from "@werft-ai/system";

import { DB_OPERATIONS, DB_SYSTEM, SPAN_ATTRIBUTES } from "./names.ts";
import {
  currentSpanContext,
  type Span,
  type SpanContext,
  type Tracer,
} from "./tracer.ts";

type Query = (...args: unknown[]) => unknown;

/** The part of a pg Pool this reads, so observability does not depend on pg. */
export interface QueryingPool {
  on(event: "connect", listener: (client: { query: Query }) => void): unknown;
}

/**
 * Characters of a statement a span carries. The head names the operation and
 * the tables; the rest was most of a database span's bytes.
 */
export const QUERY_TEXT_LENGTH = 256;

// A quoted string or a dollar-quoted body: what a statement written with a
// constant in it carries. `$1` is a placeholder, not a quote. An unclosed
// quote runs to the end, so a malformed statement shows none of its constant.
const LITERALS = /'(?:[^']|'')*(?:'|$)|\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g;
const SQLSTATE = /^[0-9A-Z]{5}$/;
// Statements that only open or close a transaction draw a span when they fail.
const QUIET_OPERATIONS: ReadonlySet<string | undefined> = new Set([
  "BEGIN",
  "COMMIT",
]);

/**
 * The statement with every literal as `?`, through the log's redaction, cut
 * to QUERY_TEXT_LENGTH after both, so a cut never reveals a literal.
 */
export function queryText(sql: string): string {
  const text = sanitizeText(sql.replace(LITERALS, "?"));
  return text.length > QUERY_TEXT_LENGTH
    ? `${text.slice(0, QUERY_TEXT_LENGTH - 1)}…`
    : text;
}

function operation(sql: string): string | undefined {
  const word = /^\s*([A-Za-z]+)/.exec(sql)?.[1]?.toUpperCase();
  return word !== undefined && DB_OPERATIONS.has(word) ? word : undefined;
}

// The statement text pg was handed; a cursor or stream is left alone.
function statement(config: unknown): string | undefined {
  if (typeof config === "string") return config;
  if (config === null || typeof config !== "object") return undefined;
  if (typeof (config as { submit?: unknown }).submit === "function") {
    return undefined;
  }
  const text = (config as { text?: unknown }).text;
  return typeof text === "string" ? text : undefined;
}

function failed(error: unknown): boolean {
  return error !== undefined && error !== null;
}

function finish(span: Span, error?: unknown): void {
  if (failed(error)) {
    // The SQLSTATE or the class only: a database error's message can quote
    // the value that failed.
    const code = (error as { code?: unknown }).code;
    const type =
      typeof code === "string" && SQLSTATE.test(code)
        ? code
        : error instanceof Error
          ? error.name
          : "Error";
    span.setAttribute("error.type", type);
    span.setError(type);
  }
  span.end();
}

interface QueryTally {
  count: number;
  durationMs: number;
}

const tallies = new AsyncLocalStorage<QueryTally>();

/**
 * Runs `work` with its statements summed onto `span` as a count and a total
 * time instead of drawing a span each. A failed statement still draws its
 * own, so a failure stays findable in the trace.
 */
export async function countQueries<T>(
  span: Span,
  work: () => Promise<T>,
): Promise<T> {
  const tally: QueryTally = { count: 0, durationMs: 0 };
  try {
    return await tallies.run(tally, work);
  } finally {
    span.setAttribute(SPAN_ATTRIBUTES.dbQueryCount, tally.count);
    span.setAttribute(SPAN_ATTRIBUTES.dbDurationMs, tally.durationMs);
  }
}

function draw(
  tracer: Tracer,
  sql: string,
  name: string | undefined,
  since?: { parent: SpanContext; startTime: number },
): Span {
  // The statement only: the values pg sends beside it never reach the span.
  return tracer.startSpan(name ?? DB_SYSTEM, {
    kind: "client",
    ...since,
    attributes: {
      "db.system.name": DB_SYSTEM,
      "db.query.text": queryText(sql),
      ...(name === undefined ? {} : { "db.operation.name": name }),
    },
  });
}

/** What settles one statement once pg answers, with its error if it failed. */
function watch(
  tracer: Tracer,
  sql: string,
  parent: SpanContext,
): (error?: unknown) => void {
  const name = operation(sql);
  const tally = tallies.getStore();
  if (tally === undefined && !QUIET_OPERATIONS.has(name)) {
    const span = draw(tracer, sql, name);
    return (error) => finish(span, error);
  }
  const startTime = Date.now();
  const started = performance.now();
  return (error) => {
    if (tally !== undefined) {
      tally.count += 1;
      tally.durationMs += performance.now() - started;
    }
    // Drawn late, so its parent and start are the ones the statement had.
    if (failed(error)) {
      finish(draw(tracer, sql, name, { parent, startTime }), error);
    }
  };
}

function traced(tracer: Tracer, query: Query): Query {
  return function (this: unknown, ...args: unknown[]) {
    const parent = currentSpanContext();
    const sql = parent === undefined ? undefined : statement(args[0]);
    if (parent === undefined || sql === undefined) {
      return query.apply(this, args);
    }
    const settle = watch(tracer, sql, parent);
    const last = args[args.length - 1];
    if (typeof last === "function") {
      args[args.length - 1] = (error: unknown, result: unknown) => {
        settle(error);
        last(error, result);
      };
      return query.apply(this, args);
    }
    let pending: unknown;
    try {
      pending = query.apply(this, args);
    } catch (error) {
      settle(error);
      throw error;
    }
    if (!(pending instanceof Promise)) {
      settle();
      return pending;
    }
    return pending.then(
      (result) => {
        settle();
        return result;
      },
      (error: unknown) => {
        settle(error);
        throw error;
      },
    );
  };
}

/**
 * `pool` drawing a CLIENT span for each statement run under the active span,
 * and none outside one. Every client the pool opens is wrapped once, so
 * `pool.query` and a transaction's statements alike draw one span each, but
 * for BEGIN and COMMIT and under countQueries, which draw one only on failure.
 */
export function traceQueries<P extends QueryingPool>(
  pool: P,
  tracer: Tracer,
): P {
  pool.on("connect", (client) => {
    client.query = traced(tracer, client.query);
  });
  return pool;
}
