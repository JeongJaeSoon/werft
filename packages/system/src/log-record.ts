/**
 * One log line, for every process: what a record holds, in which order, what
 * is masked in it, and the two ways it is written. The platform's, the
 * worker's and the egress proxy's loggers all build their lines here.
 *
 * Imports only files beside it, so the egress proxy, whose image installs
 * nothing, copies them in.
 */
import { type LogFields, sanitizeFields, sanitizeText } from "./redaction.ts";
import { conversationTurnTraceId, turnTraceId } from "./trace-id.ts";
import { LOG_IDS, type LogIdName } from "./wire-values.ts";

/** What each level is for: docs/architecture/logging.md. */
export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

/** `json`: one object per line. `text`: the same record for a person to read. */
export const LOG_FORMATS = ["json", "text"] as const;
export type LogFormat = (typeof LOG_FORMATS)[number];

function oneOf<T extends string>(
  values: readonly T[],
  given: string | undefined,
): T | undefined {
  const normalized = given?.trim().toLowerCase();
  return values.find((value) => value === normalized);
}

function fromEnv<T extends string>(
  name: string,
  values: readonly T[],
  given: string | undefined,
  unset: T,
): T {
  if (given === undefined || given.trim() === "") return unset;
  const known = oneOf(values, given);
  if (known === undefined) {
    throw new Error(
      `${name} must be one of ${values.join("|")}, got ${JSON.stringify(given)}`,
    );
  }
  return known;
}

/**
 * LOG_LEVEL as a process takes it at startup: unset or empty is `info`, and a
 * value that names no level stops the process instead of quietly logging at
 * `info`.
 */
export const logLevelFromEnv = (value: string | undefined): LogLevel =>
  fromEnv("LOG_LEVEL", LOG_LEVELS, value, "info");

/**
 * LOG_FORMAT as a process takes it at startup: unset or empty is `text` on a
 * terminal and `json` anywhere else, and any other value stops the process.
 */
export const logFormatFromEnv = (
  value: string | undefined,
  terminal: boolean = process.stdout.isTTY === true,
): LogFormat =>
  fromEnv("LOG_FORMAT", LOG_FORMATS, value, terminal ? "text" : "json");

/** As logLevelFromEnv for a logger made anywhere: an unknown level is `info`. */
export const resolveLogLevel = (value = process.env.LOG_LEVEL): LogLevel =>
  oneOf(LOG_LEVELS, value) ?? "info";

/** As logFormatFromEnv for a logger made anywhere: an unknown format is the default. */
export const resolveLogFormat = (
  value = process.env.LOG_FORMAT,
  terminal: boolean = process.stdout.isTTY === true,
): LogFormat => oneOf(LOG_FORMATS, value) ?? (terminal ? "text" : "json");

export function logsAt(threshold: LogLevel, level: LogLevel): boolean {
  return LOG_LEVELS.indexOf(level) >= LOG_LEVELS.indexOf(threshold);
}

export type LogCause = {
  readonly code?: string;
  readonly kind: string;
  /** Absent on a database's own error: its text may quote a stored value. */
  readonly message?: string;
  readonly source_code?: string;
};

/**
 * An error in a record. `code`, `type`, `category` and `retryable` are the
 * error table's (`error-definitions.ts`), so they are absent on an error the
 * table does not name; `type` also on a code no agent is told. `source` is who
 * failed outside Werft, and `source_code` the name they gave it, as they wrote
 * it: a SQLSTATE, `ECONNREFUSED`, `not_in_channel`.
 */
export type LogError = {
  readonly code?: string;
  readonly type?: string;
  readonly category?: string;
  readonly retryable?: boolean;
  readonly kind: string;
  readonly message: string;
  readonly source?: string;
  readonly source_code?: string;
  readonly causes?: readonly LogCause[];
  readonly stack?: string;
};

/**
 * Key order is the record's: `timestamp, level, service, version, event,
 * message`, the identity keys, `trace_id, span_id, error, fields`. A key with
 * no value is left out.
 */
export interface LogRecord
  extends Readonly<Partial<Record<LogIdName, string>>> {
  readonly timestamp: string;
  readonly level: LogLevel;
  readonly service?: string;
  readonly version?: string;
  readonly event?: string;
  readonly message: string;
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

/** `text` as every log line and every error output shows it. */
export const shownText = (text: string): string =>
  sanitizeText(withheldParams(text));

const MOST_CAUSES = 5;

type ErrorParts = {
  category?: unknown;
  code?: unknown;
  params?: unknown;
  query?: unknown;
  retryable?: unknown;
  source?: unknown;
  sourceCode?: unknown;
  type?: unknown;
};

const shownString = (value: unknown): string | undefined =>
  typeof value === "string" ? shownText(value) : undefined;

/** A failed Drizzle query, which carries the statement and its values. */
const isFailedQuery = ({ query, params }: ErrorParts): boolean =>
  typeof query === "string" && Array.isArray(params);

/**
 * The names of an error: the table's code when it is one of Werft's, which
 * says its category and whether to retry beside it, and otherwise the name
 * somebody else gave it.
 */
function namesOf(error: Error) {
  const { category, code, retryable, sourceCode, type } = error as ErrorParts;
  const kind = shownText(
    // Anything may have been assigned to a name or a text.
    String(
      isFailedQuery(error as ErrorParts) ? error.constructor.name : error.name,
    ),
  );
  return typeof category === "string" && typeof retryable === "boolean"
    ? {
        code: shownString(code),
        type: shownString(type),
        category,
        retryable,
        kind,
        source_code: shownString(sourceCode),
      }
    : { kind, source_code: shownString(sourceCode ?? code) };
}

/** The errors under `error`, nearest first: its cause's, or a group's. */
function causesOf(error: Error): LogCause[] {
  const seen = new Set<unknown>([error]);
  const causes: LogCause[] = [];
  const add = (cause: unknown): void => {
    if (!(cause instanceof Error) || seen.has(cause)) return;
    if (causes.length === MOST_CAUSES) return;
    seen.add(cause);
    const { code, kind, source_code } = namesOf(cause);
    causes.push(
      defined<LogCause>({
        code,
        kind,
        message:
          "severity" in cause ? undefined : shownText(String(cause.message)),
        source_code,
      }),
    );
    under(cause);
  };
  const under = (holder: Error): void => {
    if (holder instanceof AggregateError) holder.errors.forEach(add);
    add(holder.cause);
  };
  under(error);
  return causes;
}

/** `value` without its undefined keys, the others in their order. */
function defined<T extends object>(
  value: {
    [Name in keyof T]: T[Name] | undefined;
  },
): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, held]) => held !== undefined),
  ) as T;
}

/**
 * An Error as the record's `error`, masked; the stack only when debug is
 * asked for. A failed query is named by its class, and its SQLSTATE is the
 * driver error's under it.
 */
export function logError(error: Error, withStack: boolean): LogError {
  const names = namesOf(error);
  const causes = causesOf(error);
  return defined({
    code: names.code,
    type: names.type,
    category: names.category,
    retryable: names.retryable,
    kind: names.kind,
    message: shownText(String(error.message)),
    source: shownString((error as ErrorParts).source),
    source_code:
      names.source_code ??
      (isFailedQuery(error as ErrorParts) ? causes[0]?.source_code : undefined),
    causes: causes.length === 0 ? undefined : causes,
    stack:
      withStack && error.stack !== undefined
        ? shownText(error.stack)
        : undefined,
  }) as LogError;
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

/** The trace of the turn a line is about, for a line written in no span. */
function turnTraceOf(
  ids: Partial<Record<LogIdName, string>>,
): { trace_id: string } | undefined {
  const { session_id, turn_id, conversation_turn_id } = ids;
  if (session_id !== undefined && turn_id !== undefined) {
    const turn = Number(turn_id);
    return Number.isInteger(turn)
      ? { trace_id: turnTraceId(session_id, turn) }
      : undefined;
  }
  return conversation_turn_id === undefined
    ? undefined
    : { trace_id: conversationTurnTraceId(conversation_turn_id) };
}

/**
 * The record of one call of a logger. An Error given as the `error` field is
 * the record's `error`, and a string given as `event` its `event`; the ids
 * `LOG_IDS` names go to the top, a call's own before the `ids` its logger
 * works for; everything else stays under `fields`, masked.
 */
export function logRecord(line: {
  readonly at: Date;
  readonly level: LogLevel;
  readonly service?: string | undefined;
  readonly version?: string | undefined;
  readonly message: string;
  readonly ids?: { readonly [Name in LogIdName]?: unknown };
  readonly trace?: { readonly trace_id?: string; readonly span_id?: string };
  readonly fields?: LogFields | undefined;
  /** Stacks are for whoever is fixing something: at `debug` alone. */
  readonly withStack: boolean;
  readonly includeMessageBodies?: boolean;
}): LogRecord {
  const { error: raised, ...others } = line.fields ?? {};
  const lifted = raised instanceof Error ? raised : undefined;
  const fields: Record<string, unknown> = {
    ...sanitizeFields(
      withheldFields(
        lifted === undefined ? (line.fields ?? {}) : others,
        line.withStack,
      ) as LogFields,
      line.includeMessageBodies,
    ),
  };
  const event =
    typeof fields.event === "string" ? shownText(fields.event) : undefined;
  if (event !== undefined) delete fields.event;
  const ids: Partial<Record<LogIdName, string>> = {};
  for (const name of LOG_IDS) {
    const value = fields[name] ?? line.ids?.[name];
    delete fields[name];
    if (value === undefined || value === null) continue;
    ids[name] = name === "turn_id" ? String(value) : (value as string);
  }
  return defined({
    timestamp: line.at.toISOString(),
    level: line.level,
    service: line.service,
    version: line.version,
    event,
    message: shownText(line.message),
    ...ids,
    ...(line.trace?.trace_id === undefined ? turnTraceOf(ids) : line.trace),
    error: lifted === undefined ? undefined : logError(lifted, line.withStack),
    fields: Object.keys(fields).length === 0 ? undefined : fields,
  }) as LogRecord;
}

/** Characters that would move a terminal's cursor or recolor it, spelled out. */
const printable = (text: string): string =>
  text.replace(
    /(?![\n\t])\p{Cc}/gu,
    (control) => `\\u${control.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

const indented = (text: string): string => printable(text).replace(/^/gm, "  ");

function shownValue(value: unknown): string {
  if (typeof value === "string" && /^[^\s"\p{Cc}]+$/u.test(value)) return value;
  return printable(JSON.stringify(value));
}

function pairs(values: Readonly<Record<string, unknown>>, prefix = "") {
  return Object.entries(values).map(
    ([key, value]) => `${prefix}${key}=${shownValue(value)}`,
  );
}

/** The record as one line of JSON, or as a few lines a person reads. */
export function renderLogRecord(record: LogRecord, format: LogFormat): string {
  if (format === "json") return JSON.stringify(record);
  const { timestamp, level, service, event, message, error, fields, ...rest } =
    record;
  const { stack, ...failure } = error ?? {};
  const values = [
    ...pairs(failure, "error."),
    ...pairs(rest),
    ...pairs(fields ?? {}),
  ];
  return [
    [timestamp, level.toUpperCase().padEnd(5), service, event]
      .filter((part) => part !== undefined)
      .map(printable)
      .join(" "),
    // The worker's lines say their event's name again as the message.
    ...(message === event ? [] : [indented(message)]),
    ...(values.length === 0 ? [] : [`  ${values.join(" ")}`]),
    ...(stack === undefined ? [] : [indented(stack)]),
  ].join("\n");
}

/**
 * Has `log` write what nothing in the process caught, an error thrown or a
 * promise nobody waited for, and then ends the process with code 1, whether
 * or not the line could be written. Called once, before anything that could
 * fail. The line has to be out when `log` returns: nothing is waited for.
 *
 * Without this Bun goes on after a failure inside a request of `Bun.serve`,
 * and after a promise that failed while the module still waited at its top.
 */
export function logUncaught(
  log: (message: string, fields: { event: string; error: Error }) => void,
): void {
  const end = (message: string, event: string) => (thrown: unknown) => {
    try {
      log(message, { event, error: readableError(thrown) });
    } finally {
      process.exit(1);
    }
  };
  process.on(
    "uncaughtException",
    end("The process ended on an error nothing caught", "process.uncaught"),
  );
  process.on(
    "unhandledRejection",
    end("A promise nobody waited for failed", "process.unhandled_rejection"),
  );
}

/** What was thrown as an Error whose name and text can be read. */
function readableError(thrown: unknown): Error {
  try {
    if (!(thrown instanceof Error)) return new Error(String(thrown));
    // Reading either may throw, as either may be anything.
    return typeof thrown.name === "string" && typeof thrown.message === "string"
      ? thrown
      : new Error(String(thrown.message));
  } catch {
    return new Error("What was thrown cannot be read");
  }
}
