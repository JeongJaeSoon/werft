import {
  type LogFormat,
  type LogLevel,
  type LogRecord,
  renderLogRecord,
  resolveLogFormat,
  resolveLogLevel,
  spanLogFields,
} from "@werft-ai/observability";
import { logRecord, logsAt } from "@werft-ai/system/log-record";
import type { LogIdName } from "@werft-ai/system/wire-values";

export type WorkerLogger = {
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
  error(event: string, fields?: Record<string, unknown>): void;
  /**
   * What the process works for from here on: every later line carries these
   * ids and none given before, whoever writes it. A line's own win.
   */
  identify?(ids: { readonly [Name in LogIdName]?: string | undefined }): void;
};

/** The `service` of every line the session worker writes. */
export const WORKER_SERVICE = "werft-worker";

/** The `service` of every line the conversation runtime writes. */
export const CONVERSATION_RUNTIME_SERVICE = "werft-conversation-runtime";

/**
 * The platform's log line, called by the event's name: a string given as the
 * `message` field is the line's message, which is otherwise the event again.
 * Keys that name a message body are kept: the worker logs no bodies, and the
 * rule would drop `input_id`.
 */
export function createConsoleLogger(
  options: {
    format?: LogFormat;
    level?: string | undefined;
    service?: string | undefined;
    version?: string | undefined;
    now?: () => Date;
    write?: (line: string) => void;
    /** Takes a copy of each record beside the written line; must not throw. */
    forward?: (record: LogRecord) => void;
  } = {},
): WorkerLogger & { debug: WorkerLogger["info"] } {
  const configured = resolveLogLevel(options.level);
  const format = options.format ?? resolveLogFormat();
  const now = options.now ?? (() => new Date());
  const write = options.write ?? ((line: string) => console.log(line));
  let ids: Parameters<NonNullable<WorkerLogger["identify"]>>[0] = {};
  const emit =
    (level: LogLevel) =>
    (event: string, fields: Record<string, unknown> = {}): void => {
      if (!logsAt(configured, level)) return;
      const { message, ...others } = fields;
      const said = typeof message === "string";
      const record = logRecord({
        at: now(),
        level,
        service: options.service,
        version: options.version,
        message: said ? message : event,
        ids,
        trace: spanLogFields(),
        fields: { ...(said ? others : fields), event },
        withStack: configured === "debug",
        includeMessageBodies: true,
      });
      write(renderLogRecord(record, format));
      options.forward?.(record);
    };
  return {
    debug: emit("debug"),
    info: emit("info"),
    warn: emit("warn"),
    error: emit("error"),
    identify(given) {
      ids = given;
    },
  };
}
