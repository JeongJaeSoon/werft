// Log lines on their way from another process to the api, which sends them on.
import {
  LOG_LEVELS,
  type LogError,
  type LogRecord,
} from "@werft-ai/system/log-record";
import { LOG_IDS, type LogIdName } from "@werft-ai/system/wire-values";

/**
 * Which parts of a line of the session worker or the conversation runtime
 * may leave the installation. What an engine or a command said can be in any
 * part that is free text, so a part goes only when it is named here as one
 * that cannot hold it. A part added to the record has to be named to compile.
 */
export const WORKER_LINE_PARTS = {
  timestamp: "sent",
  level: "sent",
  service: "sent",
  version: "sent",
  event: "sent",
  message: "withheld",
  trace_id: "sent",
  span_id: "sent",
  error: "in_part",
  fields: "withheld",
  request_id: "sent",
  session_id: "sent",
  turn_id: "sent",
  conversation_turn_id: "sent",
  attempt_id: "sent",
  exchange_id: "sent",
  workspace_id: "sent",
  runtime_token_id: "sent",
} as const satisfies Record<keyof LogRecord, "sent" | "in_part" | "withheld">;

/** The same of the line's `error`. */
export const WORKER_ERROR_PARTS = {
  code: "sent",
  category: "sent",
  retryable: "sent",
  kind: "sent",
  message: "withheld",
  source: "withheld",
  source_code: "withheld",
  causes: "withheld",
  stack: "withheld",
} as const satisfies Record<keyof LogError, "sent" | "withheld">;

// A name or a number: nothing with a space in it, so no sentence, and too
// short for a line of code.
const WORD = /^[A-Za-z0-9_.:-]{1,80}$/;

const wordsOf = (
  given: Readonly<Record<string, unknown>>,
  parts: Readonly<Record<string, string>>,
): Record<string, string | boolean> =>
  Object.fromEntries(
    Object.entries(parts).flatMap(([part, goes]) => {
      const value = given[part];
      return goes === "sent" &&
        (typeof value === "boolean" ||
          (typeof value === "string" && WORD.test(value)))
        ? [[part, value]]
        : [];
    }),
  );

/**
 * A worker's line without a word anybody wrote: its event names it, and the
 * message is that name again. Used by the worker as it hands a line over and
 * by the api as it takes one, since the worker's side is not to be trusted.
 */
export function withoutWords(record: LogRecord): LogRecord {
  const { error } = record;
  const words = wordsOf({ ...record }, WORKER_LINE_PARTS);
  const named = error && wordsOf({ ...error }, WORKER_ERROR_PARTS);
  const event = typeof words.event === "string" ? words.event : "worker.line";
  return {
    ...words,
    timestamp: record.timestamp,
    level: record.level,
    event,
    message: event,
    ...(named === undefined
      ? {}
      : { error: { kind: "Error", ...named, message: event } }),
  } as LogRecord;
}

const LEVELS: ReadonlySet<unknown> = new Set(LOG_LEVELS);
const TRACE_ID = /^[0-9a-f]{32}$/;
const SPAN_ID = /^[0-9a-f]{16}$/;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const textOf = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

/** One line as another process of Werft writes it, or null for anything else. */
function lineOf(text: string): LogRecord | null {
  let given: unknown;
  try {
    given = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(given)) return null;
  const { timestamp, level, message, error, fields } = given;
  const atMs = typeof timestamp === "string" ? Date.parse(timestamp) : NaN;
  if (
    !Number.isFinite(atMs) ||
    !LEVELS.has(level) ||
    typeof message !== "string"
  )
    return null;
  const traceId = textOf(given.trace_id);
  const spanId = textOf(given.span_id);
  const ids: Partial<Record<LogIdName, string>> = {};
  for (const name of LOG_IDS) {
    const id = textOf(given[name]);
    if (id !== undefined) ids[name] = id;
  }
  const event = textOf(given.event);
  const version = textOf(given.version);
  return {
    timestamp: new Date(atMs).toISOString(),
    level: level as LogRecord["level"],
    ...(version !== undefined && WORD.test(version) ? { version } : {}),
    ...(event === undefined ? {} : { event }),
    message,
    ...ids,
    ...(traceId !== undefined && TRACE_ID.test(traceId)
      ? { trace_id: traceId }
      : {}),
    ...(spanId !== undefined && SPAN_ID.test(spanId)
      ? { span_id: spanId }
      : {}),
    ...(isObject(error) &&
    typeof error.kind === "string" &&
    typeof error.message === "string"
      ? { error: error as LogError }
      : {}),
    ...(isObject(fields) ? { fields } : {}),
  };
}

/** The records of a body of lines, and how many of its lines are none. */
export function logLinesOf(body: string): {
  records: LogRecord[];
  unread: number;
} {
  const lines = body.split("\n").filter((line) => line.trim() !== "");
  const records = lines.map(lineOf).filter((record) => record !== null);
  return { records, unread: lines.length - records.length };
}
