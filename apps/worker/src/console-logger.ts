import {
  LOG_LEVELS,
  type LogLevel,
  logError,
  resolveLogLevel,
  sanitizeFields,
  sanitizeText,
} from "@werft-ai/observability";

export type WorkerLogger = {
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
  error(event: string, fields?: Record<string, unknown>): void;
};

/** The `service` of every line the session worker writes. */
export const WORKER_SERVICE = "werft-worker";

/** The `service` of every line the conversation runtime writes. */
export const CONVERSATION_RUNTIME_SERVICE = "werft-conversation-runtime";

/** Kept at the top of the record rather than under `fields`. */
const TOP_LEVEL_FIELDS = [
  "request_id",
  "session_id",
  "turn_id",
  "attempt_id",
  "workspace_id",
] as const;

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
      for (const key of TOP_LEVEL_FIELDS) {
        if (!(key in rest)) continue;
        const value = rest[key];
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
  };
}
