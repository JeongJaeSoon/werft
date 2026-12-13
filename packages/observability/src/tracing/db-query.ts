import { sanitizeText } from "@werft-ai/system";

import { DB_OPERATIONS, DB_SYSTEM } from "./names.ts";
import { currentSpanContext, type Span, type Tracer } from "./tracer.ts";

type Query = (...args: unknown[]) => unknown;

/** The part of a pg Pool this reads, so observability does not depend on pg. */
export interface QueryingPool {
  on(event: "connect", listener: (client: { query: Query }) => void): unknown;
}

// A quoted string or a dollar-quoted body: what a statement written with a
// constant in it carries. `$1` is a placeholder, not a quote.
const LITERALS = /'(?:[^']|'')*'|\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g;
const SQLSTATE = /^[0-9A-Z]{5}$/;

/** The statement with every literal as `?`, through the log's redaction. */
export function queryText(sql: string): string {
  return sanitizeText(sql.replace(LITERALS, "?"));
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

function finish(span: Span, error?: unknown): void {
  if (error !== undefined && error !== null) {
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

function traced(tracer: Tracer, query: Query): Query {
  return function (this: unknown, ...args: unknown[]) {
    const sql =
      currentSpanContext() === undefined ? undefined : statement(args[0]);
    if (sql === undefined) return query.apply(this, args);
    const name = operation(sql);
    // The statement only: the values pg sends beside it never reach the span.
    const span = tracer.startSpan(name ?? DB_SYSTEM, {
      kind: "client",
      attributes: {
        "db.system.name": DB_SYSTEM,
        "db.query.text": queryText(sql),
        ...(name === undefined ? {} : { "db.operation.name": name }),
      },
    });
    const last = args[args.length - 1];
    if (typeof last === "function") {
      args[args.length - 1] = (error: unknown, result: unknown) => {
        finish(span, error);
        last(error, result);
      };
      return query.apply(this, args);
    }
    let pending: unknown;
    try {
      pending = query.apply(this, args);
    } catch (error) {
      finish(span, error);
      throw error;
    }
    if (!(pending instanceof Promise)) {
      finish(span);
      return pending;
    }
    return pending.then(
      (result) => {
        finish(span);
        return result;
      },
      (error: unknown) => {
        finish(span, error);
        throw error;
      },
    );
  };
}

/**
 * `pool` drawing a CLIENT span for each statement run under the active span,
 * and none outside one. Every client the pool opens is wrapped once, so
 * `pool.query` and a transaction's statements alike draw one span each.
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
