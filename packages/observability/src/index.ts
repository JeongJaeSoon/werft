import { AsyncLocalStorage } from "node:async_hooks";

import { type LogFields, sanitizeFields, sanitizeText } from "@werft-ai/system";

import { currentSpanContext } from "./tracing/tracer.ts";

export {
  type LogFields,
  REDACTED,
  sanitizeFields,
  sanitizeText,
} from "@werft-ai/system";
export {
  type CollectorSettings,
  type ContentMode,
  type ContentSettings,
  type IngestSizes,
  parseCollectorSettings,
  parseTracingSettings,
  type TracingSettings,
  traceCollectorEndpoint,
} from "./tracing/config.ts";
export { isContentAttribute } from "./tracing/content-attributes.ts";
export { countQueries, traceQueries } from "./tracing/db-query.ts";
export type {
  IngestAttributes,
  IngestAttributeValue,
  IngestSpan,
} from "./tracing/ingest-span.ts";
export { SPAN_ATTRIBUTES, SPAN_NAMES } from "./tracing/names.ts";
export { tracedFetch } from "./tracing/outbound-fetch.ts";
export { createTelemetryPolicy } from "./tracing/telemetry-policy.ts";
export {
  conversationTurnTraceId,
  type TraceId,
  turnTraceId,
} from "./tracing/trace-id.ts";
export {
  currentSpanContext,
  formatTraceparent,
  noopTracer,
  parseTraceparent,
  type Span,
  type SpanAttributeValue,
  type SpanContext,
  type StartSpanOptions,
  sampleByTraceId,
  type Tracer,
} from "./tracing/tracer.ts";

/** The two keys belong to the active span, so a hand-set context value never survives. */
function contextWithoutSpanKeys(
  context: ObservabilityContext,
): ObservabilityContext {
  const { trace_id: _trace, span_id: _span, ...rest } = context;
  return rest;
}

/** `trace_id`/`span_id` of the active span; no keys at all outside a span. */
function spanLogFields(): { trace_id?: string; span_id?: string } {
  const span = currentSpanContext();
  return span ? { trace_id: span.traceId, span_id: span.spanId } : {};
}

export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];

export interface ObservabilityContext {
  readonly request_id?: string;
  readonly session_id?: string;
  readonly turn_id?: string | number;
  readonly attempt_id?: string;
  readonly workspace_id?: string;
  /** The conversation runtime token a request came with: its id, never the token. */
  readonly runtime_token_id?: string;
  readonly trace_id?: string;
  readonly span_id?: string;
}

/** The identity keys a record carries at its top, lifted out of `fields`. */
const IDENTITY_KEYS = [
  "request_id",
  "session_id",
  "turn_id",
  "attempt_id",
  "workspace_id",
  "runtime_token_id",
] as const;

export interface LogError {
  readonly kind: string;
  readonly message: string;
  readonly stack?: string;
  readonly code?: string;
}

/** The release the image was built as; a local build has none. */
export function imageVersion(environment: NodeJS.ProcessEnv): string {
  return environment.WERFT_VERSION?.trim() || "0.0.0-unknown";
}

export interface LogIdentity {
  readonly service: string;
  readonly version: string;
}

let logIdentity: LogIdentity | undefined;

/**
 * Names the process on every record from here on, loggers made before this
 * call included: an entry point calls it once, before it logs. `undefined`
 * forgets the name again.
 */
export function setLogIdentity(
  identity: { service: string; version?: string | undefined } | undefined,
): void {
  logIdentity =
    identity === undefined
      ? undefined
      : {
          service: identity.service,
          version: identity.version ?? imageVersion(process.env),
        };
}

/**
 * Key order is the record's: `timestamp, level, service, version, event,
 * message`, the identity keys, `trace_id, span_id, error, fields`. A key with
 * no value is left out; `service` and `version` are there once the process
 * named itself with setLogIdentity.
 */
export interface LogRecord {
  readonly timestamp: string;
  readonly level: LogLevel;
  readonly service?: string;
  readonly version?: string;
  readonly event?: string;
  readonly message: string;
  readonly request_id?: string;
  readonly session_id?: string;
  readonly turn_id?: string;
  readonly attempt_id?: string;
  readonly workspace_id?: string;
  readonly runtime_token_id?: string;
  readonly trace_id?: string;
  readonly span_id?: string;
  readonly error?: LogError;
  readonly fields?: LogFields;
}

export const PARAMS_WITHHELD = "[params withheld]";
// A failed Drizzle query's text ends with the statement's parameter values,
// which hold whatever the request carried (a token hash, a person's words).
// Nothing says where they end, so the rest of the text goes, wherever the
// text was copied to.
const QUERY_PARAMS = /(Failed query: [\s\S]*?\nparams: )[\s\S]*/;

/** `text` with a failed query's parameter values cut, as the log shows it. */
export function withheldParams(text: string): string {
  return text.includes("\nparams: ")
    ? text.replace(QUERY_PARAMS, (_, head: string) => head + PARAMS_WITHHELD)
    : text;
}

/**
 * An Error as the record's `error`, masked; the stack only when debug is
 * asked for. A failed query is named by its class, and its SQLSTATE is the
 * driver error's under it.
 */
export function logError(error: Error, withStack: boolean): LogError {
  const failed = error as { query?: unknown; params?: unknown };
  const query =
    typeof failed.query === "string" && Array.isArray(failed.params);
  const code =
    (error as { code?: unknown }).code ??
    (query
      ? (error.cause as { code?: unknown } | null | undefined)?.code
      : undefined);
  const shown = (text: string) => sanitizeText(withheldParams(text));
  return {
    kind: shown(query ? error.constructor.name : error.name),
    message: shown(error.message),
    ...(withStack && error.stack !== undefined
      ? { stack: shown(error.stack) }
      : {}),
    ...(typeof code === "string" ? { code: shown(code) } : {}),
  };
}

// Fields copy an error's text by hand, or hold the error itself: each string
// loses a failed query's parameter values, and an Error is shown as the
// record's `error` is, never as its own properties (a query's `params`).
function withheldFields(value: unknown, withStack: boolean): unknown {
  if (typeof value === "string") return withheldParams(value);
  if (value instanceof Error) return logError(value, withStack);
  if (Array.isArray(value)) {
    return value.map((entry) => withheldFields(entry, withStack));
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, held]) => [
        key,
        withheldFields(held, withStack),
      ]),
    );
  }
  return value;
}

export interface LogSink {
  write(record: LogRecord): void | Promise<void>;
}

export interface LoggerOptions {
  readonly level?: LogLevel | string;
  readonly sinks?: readonly LogSink[];
  readonly includeMessageBodies?: boolean;
  readonly now?: () => Date;
}

const levelRank: Readonly<Record<LogLevel, number>> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

function isLogLevel(value: string | undefined): value is LogLevel {
  return (
    value !== undefined && (LOG_LEVELS as readonly string[]).includes(value)
  );
}

export function resolveLogLevel(value = process.env.LOG_LEVEL): LogLevel {
  // Trimmed like logLevelFromEnv, so a level that passed startup is the one
  // the logger runs at.
  const normalized = value?.trim().toLowerCase();
  return isLogLevel(normalized) ? normalized : "info";
}

/**
 * LOG_LEVEL as a process takes it at startup: unset or empty is `info`, and a
 * value that names no level stops the process instead of quietly logging at
 * `info`.
 */
export function logLevelFromEnv(value: string | undefined): LogLevel {
  if (value === undefined || value.trim() === "") return "info";
  const normalized = value.trim().toLowerCase();
  if (!isLogLevel(normalized)) {
    throw new Error(
      `LOG_LEVEL must be one of ${LOG_LEVELS.join("|")}, got ${JSON.stringify(value)}`,
    );
  }
  return normalized;
}

export class MemoryLogSink implements LogSink {
  readonly records: LogRecord[] = [];

  write(record: LogRecord): void {
    this.records.push(record);
  }
}

class StdoutLogSink implements LogSink {
  write(record: LogRecord): void {
    console.log(JSON.stringify(record));
  }
}

export class StructuredLogger {
  private readonly context = new AsyncLocalStorage<ObservabilityContext>();
  private readonly includeMessageBodies: boolean;
  private readonly level: LogLevel;
  private readonly now: () => Date;
  private readonly sinks: readonly LogSink[];

  constructor(options: LoggerOptions = {}) {
    this.level = resolveLogLevel(options.level);
    this.sinks = options.sinks ?? [new StdoutLogSink()];
    this.includeMessageBodies = options.includeMessageBodies ?? false;
    this.now = options.now ?? (() => new Date());
  }

  getContext(): ObservabilityContext {
    return this.context.getStore() ?? {};
  }

  withContext<T>(context: ObservabilityContext, run: () => T): T {
    return this.context.run({ ...this.getContext(), ...context }, run);
  }

  debug(message: string, fields?: LogFields): void {
    this.log("debug", message, fields);
  }

  info(message: string, fields?: LogFields): void {
    this.log("info", message, fields);
  }

  warn(message: string, fields?: LogFields): void {
    this.log("warn", message, fields);
  }

  error(message: string, fields?: LogFields): void {
    this.log("error", message, fields);
  }

  log(level: LogLevel, message: string, fields?: LogFields): void {
    if (levelRank[level] < levelRank[this.level]) {
      return;
    }

    let record: LogRecord;
    try {
      const { error: raised, ...others } = fields ?? {};
      const lifted = raised instanceof Error ? raised : undefined;
      const rest: Record<string, unknown> = {
        ...sanitizeFields(
          withheldFields(
            lifted === undefined ? (fields ?? {}) : others,
            this.level === "debug",
          ) as LogFields,
          this.includeMessageBodies,
        ),
      };
      const event = typeof rest.event === "string" ? rest.event : undefined;
      if (event !== undefined) delete rest.event;
      const identity: Record<string, unknown> = {
        ...contextWithoutSpanKeys(this.getContext()),
      };
      for (const key of IDENTITY_KEYS) {
        if (!(key in rest)) continue;
        const value = rest[key];
        delete rest[key];
        if (value !== undefined && value !== null) identity[key] = value;
      }
      const top: Record<string, unknown> = {};
      for (const key of IDENTITY_KEYS) {
        const value = identity[key];
        if (value === undefined || value === null) continue;
        top[key] = key === "turn_id" ? String(value) : value;
      }
      record = {
        timestamp: this.now().toISOString(),
        level,
        ...logIdentity,
        ...(event === undefined ? {} : { event }),
        message: sanitizeText(withheldParams(message)),
        ...top,
        // Read when the line is written: the active span changes inside one request.
        ...spanLogFields(),
        ...(lifted === undefined
          ? {}
          : { error: logError(lifted, this.level === "debug") }),
        ...(Object.keys(rest).length > 0 ? { fields: rest } : {}),
      };
    } catch {
      return;
    }

    for (const sink of this.sinks) {
      try {
        const result = sink.write(record);
        if (result instanceof Promise) {
          void result.catch(() => undefined);
        }
      } catch {
        // Logging must never make a worker or API request fail.
      }
    }
  }
}

export function createLogger(options: LoggerOptions = {}): StructuredLogger {
  return new StructuredLogger(options);
}
