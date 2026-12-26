import {
  LOG_LEVELS,
  type LogLevel,
  logError,
  resolveLogLevel,
  sanitizeFields,
  sanitizeText,
} from "@werft-ai/observability";
import { LOG_IDS, type LogIdName } from "@werft-ai/system/wire-values";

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
 * One JSON object per line, in the platform logger's shape: `timestamp`,
 * `level`, `service`, `version`, `event`, `message`, the identity keys, the
 * `error` of an Error given as the `error` field, then everything else under
 * `fields`, masked by the platform's log rules. Keys that name a message body
 * are kept: the worker logs no bodies, and the rule would drop `input_id`.
 */
export function createConsoleLogger(
  options: {
    level?: string | undefined;
    service?: string | undefined;
    version?: string | undefined;
    now?: () => Date;
    write?: (line: string) => void;
  } = {},
): WorkerLogger & { debug: WorkerLogger["info"] } {
  const configured = resolveLogLevel(options.level);
  const threshold = LOG_LEVELS.indexOf(configured);
  const now = options.now ?? (() => new Date());
  const write = options.write ?? ((line: string) => console.log(line));
  let identity: Parameters<NonNullable<WorkerLogger["identify"]>>[0] = {};
  const emit =
    (level: LogLevel) =>
    (event: string, fields?: Record<string, unknown>): void => {
      if (LOG_LEVELS.indexOf(level) < threshold) return;
      const { error: raised, ...others } = fields ?? {};
      const lifted = raised instanceof Error ? raised : undefined;
      const { event: _event, ...rest }: Record<string, unknown> =
        sanitizeFields(lifted === undefined ? (fields ?? {}) : others, true);
      const message = rest.message;
      if (typeof message === "string") delete rest.message;
      const top: Record<string, unknown> = {};
      for (const key of LOG_IDS) {
        const value = rest[key] ?? identity[key];
        delete rest[key];
        if (value === undefined || value === null) continue;
        top[key] = key === "turn_id" ? String(value) : value;
      }
      const name = sanitizeText(event);
      write(
        JSON.stringify({
          timestamp: now().toISOString(),
          level,
          service: options.service,
          version: options.version,
          event: name,
          message: typeof message === "string" ? message : name,
          ...top,
          error:
            lifted === undefined
              ? undefined
              : logError(lifted, configured === "debug"),
          fields: Object.keys(rest).length > 0 ? rest : undefined,
        }),
      );
    };
  return {
    debug: emit("debug"),
    info: emit("info"),
    warn: emit("warn"),
    error: emit("error"),
    identify(ids) {
      identity = ids;
    },
  };
}
