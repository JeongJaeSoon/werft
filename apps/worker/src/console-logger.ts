import {
  LOG_LEVELS,
  type LogLevel,
  resolveLogLevel,
  sanitizeFields,
  sanitizeText,
} from "@werft-ai/observability";

export type WorkerLogger = {
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
  error(event: string, fields?: Record<string, unknown>): void;
};

/** The release the image was built as; a local build has none. */
export function imageVersion(environment: NodeJS.ProcessEnv): string {
  return environment.WERFT_VERSION?.trim() || "0.0.0-unknown";
}

/** Kept at the top of the record rather than under `fields`. */
const TOP_LEVEL_FIELDS = [
  "request_id",
  "session_id",
  "turn_id",
  "attempt_id",
  "workspace_id",
] as const;

/** An Error as the record's `error`; the stack only when debug is asked for. */
function errorRecord(error: Error, withStack: boolean) {
  const code = (error as { code?: unknown }).code;
  return {
    kind: sanitizeText(error.name),
    message: sanitizeText(error.message),
    ...(withStack && error.stack !== undefined
      ? { stack: sanitizeText(error.stack) }
      : {}),
    ...(typeof code === "string" ? { code: sanitizeText(code) } : {}),
  };
}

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
              : errorRecord(lifted, configured === "debug"),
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
