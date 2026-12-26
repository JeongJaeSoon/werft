import { AsyncLocalStorage } from "node:async_hooks";

import type { LogFields } from "@werft-ai/system";
import {
  type LogFormat,
  type LogLevel,
  type LogRecord,
  logRecord,
  logsAt,
  logUncaught,
  renderLogRecord,
  resolveLogFormat,
  resolveLogLevel,
  shownText,
} from "@werft-ai/system/log-record";
import type { LogIdName } from "@werft-ai/system/wire-values";

import { currentSpanContext } from "./tracing/tracer.ts";

export {
  type LogFields,
  REDACTED,
  sanitizeFields,
  sanitizeText,
} from "@werft-ai/system";
export {
  LOG_FORMATS,
  LOG_LEVELS,
  type LogError,
  type LogFormat,
  type LogLevel,
  type LogRecord,
  logError,
  logFormatFromEnv,
  logLevelFromEnv,
  PARAMS_WITHHELD,
  renderLogRecord,
  resolveLogFormat,
  resolveLogLevel,
  shownText,
  withheldParams,
} from "@werft-ai/system/log-record";
export {
  conversationTurnTraceId,
  type TraceId,
  turnTraceId,
} from "@werft-ai/system/trace-id";
export { logLinesOf, withoutWords } from "./otlp/log-lines.ts";
export {
  otlpLogOf,
  processResource,
  roughBytes,
  SEVERITY_NUMBERS,
} from "./otlp/log-records.ts";
export {
  OTLP_SIGNALS,
  type OtlpAttributes,
  type OtlpAttributeValue,
  type OtlpHistogram,
  type OtlpLog,
  type OtlpMetric,
  type OtlpPoint,
  type OtlpResource,
  type OtlpSignal,
  type OtlpTemporality,
} from "./otlp/signals.ts";
export {
  type CollectorSettings,
  type IngestSizes,
  parseCollectorSettings,
  parseTracingSettings,
  type TracingSettings,
  telemetryIngestUrl,
} from "./tracing/config.ts";
export { countQueries, traceQueries } from "./tracing/db-query.ts";
export type {
  IngestAttributes,
  IngestAttributeValue,
  IngestSpan,
} from "./tracing/ingest-span.ts";
export {
  SPAN_ATTRIBUTES,
  SPAN_NAMES,
  WORKER_SPAN_ATTRIBUTES,
} from "./tracing/names.ts";
export { tracedFetch } from "./tracing/outbound-fetch.ts";
export {
  createTelemetryPolicy,
  type TelemetryPolicy,
} from "./tracing/telemetry-policy.ts";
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

/** `trace_id`/`span_id` of the active span; no keys at all outside a span. */
export function spanLogFields(): { trace_id?: string; span_id?: string } {
  const span = currentSpanContext();
  return span ? { trace_id: span.traceId, span_id: span.spanId } : {};
}

export type ObservabilityContext = {
  readonly [Name in LogIdName]?: Name extends "turn_id"
    ? string | number
    : string;
} & {
  /** Never written: a line's trace is the active span's or its own turn's. */
  readonly trace_id?: string;
  readonly span_id?: string;
};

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

export interface LogSink {
  write(record: LogRecord): void | Promise<void>;
}

export interface LoggerOptions {
  readonly level?: LogLevel | string;
  readonly sinks?: readonly LogSink[];
  readonly includeMessageBodies?: boolean;
  readonly now?: () => Date;
}

export class MemoryLogSink implements LogSink {
  readonly records: LogRecord[] = [];

  write(record: LogRecord): void {
    this.records.push(record);
  }
}

/** Writes each record as LOG_FORMAT asks, to stdout unless `write` says where. */
export function consoleLogSink(
  write: (line: string) => void = (line) => console.log(line),
  format: LogFormat = resolveLogFormat(),
): LogSink {
  return { write: (record) => write(renderLogRecord(record, format)) };
}

let processSink: LogSink | undefined;

/**
 * Has every logger of the process that was given no sinks of its own write to
 * `sink` beside stdout, those made before this call included, and what ends
 * the process as well. `undefined` takes it away again.
 */
export function setProcessLogSink(sink: LogSink | undefined): void {
  processSink = sink;
}

const toProcessSink: LogSink = {
  write: (record) => processSink?.write(record),
};

const defaultSinks = (): readonly LogSink[] => [
  consoleLogSink(),
  toProcessSink,
];

export class StructuredLogger {
  private readonly context = new AsyncLocalStorage<ObservabilityContext>();
  private readonly includeMessageBodies: boolean;
  private readonly level: LogLevel;
  private readonly now: () => Date;
  private readonly sinks: readonly LogSink[];

  constructor(options: LoggerOptions = {}) {
    this.level = resolveLogLevel(options.level);
    this.sinks = options.sinks ?? defaultSinks();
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
    if (!logsAt(this.level, level)) return;

    let record: LogRecord;
    try {
      record = logRecord({
        at: this.now(),
        level,
        ...logIdentity,
        message,
        ids: this.getContext(),
        // Read when the line is written: the active span changes inside one request.
        trace: spanLogFields(),
        fields,
        withStack: this.level === "debug",
        includeMessageBodies: this.includeMessageBodies,
      });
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

/** A logger whose lines leave stdout to the program's own output. */
export function stderrLogger(): StructuredLogger {
  return createLogger({
    sinks: [
      consoleLogSink(
        (line) => console.error(line),
        resolveLogFormat(undefined, process.stderr.isTTY === true),
      ),
      toProcessSink,
    ],
  });
}

let watched = false;

/**
 * What an entry point calls before anything that could fail: names the
 * process on its log lines, and has what it does not catch written as one of
 * them, on stderr. `log` is for a process that masks more than this does.
 */
export function startProcess(
  identity: Parameters<typeof setLogIdentity>[0],
  log: Parameters<typeof logUncaught>[0] = (message, fields) =>
    stderrLogger().error(message, fields),
): void {
  setLogIdentity(identity);
  if (watched) return;
  watched = true;
  logUncaught(log);
}

/** An error that ends the program's work, as a log line on stderr; the process will end with code 1. */
export function reportFailure(error: unknown): void {
  process.exitCode = 1;
  stderrLogger().error("The program failed", {
    event: "process.failed",
    error: error instanceof Error ? error : new Error(String(error)),
  });
}

/** A sentence for the person at the terminal, on stderr, masked as a log line is. */
export function printError(text: string): void {
  console.error(shownText(text));
}
