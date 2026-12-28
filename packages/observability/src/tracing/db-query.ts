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
/**
 * From how long a statement gets a span of its own. A tenth of a second is
 * about what a person begins to notice, and well past what a lookup by an
 * index takes, so one that long is worth finding by itself.
 */
export const SLOW_QUERY_MS = 100;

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
 * Runs `work` with the statements under it summed onto `span`: how many, and
 * how long they took together. Work that asked nothing adds nothing.
 */
export async function countQueries<T>(
  span: Span,
  work: () => Promise<T>,
): Promise<T> {
  const tally: QueryTally = { count: 0, durationMs: 0 };
  try {
    return await tallies.run(tally, work);
  } finally {
    if (tally.count > 0) {
      span.setAttribute(SPAN_ATTRIBUTES.dbQueryCount, tally.count);
      span.setAttribute(SPAN_ATTRIBUTES.dbDurationMs, tally.durationMs);
    }
  }
}

/** What settles one statement once pg answers, with its error if it failed. */
function watch(
  tracer: Tracer,
  sql: string,
  parent: SpanContext,
  slowMs: number,
): (error?: unknown) => void {
  const tally = tallies.getStore();
  const startTime = Date.now();
  const started = performance.now();
  return (error) => {
    const tookMs = performance.now() - started;
    if (tally !== undefined) {
      tally.count += 1;
      tally.durationMs += tookMs;
    }
    if (!failed(error) && tookMs < slowMs) return;
    const name = operation(sql);
    // Drawn late, so its parent and start are the ones the statement had. The
    // statement only: the values pg sends beside it never reach the span.
    const span = tracer.startSpan(name ?? DB_SYSTEM, {
      kind: "client",
      parent,
      startTime,
      attributes: {
        "db.system.name": DB_SYSTEM,
        "db.query.text": queryText(sql),
        ...(name === undefined ? {} : { "db.operation.name": name }),
      },
    });
    finish(span, error);
  };
}

function traced(tracer: Tracer, query: Query, slowMs: number): Query {
  return function (this: unknown, ...args: unknown[]) {
    const parent = currentSpanContext();
    const sql = parent === undefined ? undefined : statement(args[0]);
    if (parent === undefined || sql === undefined) {
      return query.apply(this, args);
    }
    const settle = watch(tracer, sql, parent, slowMs);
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
 * `pool` drawing a CLIENT span for each statement under the active span that
 * failed or took SLOW_QUERY_MS, and none for any other: those are counted on
 * the span they ran under (`countQueries`). Every client the pool opens is
 * wrapped once, for `pool.query` and a transaction's statements alike.
 */
export function traceQueries<P extends QueryingPool>(
  pool: P,
  tracer: Tracer,
  slowMs = SLOW_QUERY_MS,
): P {
  pool.on("connect", (client) => {
    client.query = traced(tracer, client.query, slowMs);
  });
  return pool;
}
