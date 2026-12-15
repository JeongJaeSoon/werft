import { sanitizeFields, sanitizeText } from "./redaction.ts";

/**
 * A small logger instead of `@werft-ai/observability`: the proxy's
 * image copies only its own directory and installs nothing
 * (tests/images.test.ts), so it carries no workspace dependency. It masks by
 * the platform's rules all the same (`./redaction.ts`), and the
 * record shape matches the platform logger's so the lines parse the same way.
 */

/** The `service` of every line the proxy writes. */
export const PROXY_SERVICE = "werft-egress-proxy";

const PROXY_LOG_LEVELS = ["debug", "info", "warn", "error"] as const;

export type ProxyLogLevel = (typeof PROXY_LOG_LEVELS)[number];

type ProxyLogFields = Readonly<Record<string, unknown>>;

export type ProxyLogger = {
  debug(message: string, fields?: ProxyLogFields): void;
  error(message: string, fields?: ProxyLogFields): void;
  info(message: string, fields?: ProxyLogFields): void;
  warn(message: string, fields?: ProxyLogFields): void;
};

const rank: Readonly<Record<ProxyLogLevel, number>> = {
  debug: 10,
  error: 40,
  info: 20,
  warn: 30,
};

// Unset or empty is `info`; a value naming no level stops the proxy rather
// than quietly logging at `info`.
export function resolveProxyLogLevel(value: string | undefined): ProxyLogLevel {
  if (value === undefined || value.trim() === "") return "info";
  const normalized = value.trim().toLowerCase();
  if (!(PROXY_LOG_LEVELS as readonly string[]).includes(normalized)) {
    throw new Error(
      `LOG_LEVEL must be one of ${PROXY_LOG_LEVELS.join("|")}, got ${JSON.stringify(value)}`,
    );
  }
  return normalized as ProxyLogLevel;
}

/** Kept at the top of the record rather than under `fields`. */
const IDENTITY_KEYS = [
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

export function createProxyLogger(
  level: ProxyLogLevel = "info",
  write: (line: string) => void = (line) => {
    console.log(line);
  },
  identity: { service?: string; version?: string } = {},
): ProxyLogger {
  const emit =
    (at: ProxyLogLevel) => (message: string, fields?: ProxyLogFields) => {
      if (rank[at] < rank[level]) return;
      const { error: raised, ...others } = fields ?? {};
      const lifted = raised instanceof Error ? raised : undefined;
      const given = lifted === undefined ? fields : others;
      const kept: Record<string, unknown> | undefined =
        given === undefined ? undefined : { ...sanitizeFields(given) };
      const event = typeof kept?.event === "string" ? kept.event : undefined;
      if (event !== undefined) delete kept?.event;
      const top: Record<string, unknown> = {};
      for (const key of IDENTITY_KEYS) {
        if (kept === undefined || !(key in kept)) continue;
        const value = kept[key];
        delete kept[key];
        if (value === undefined || value === null) continue;
        top[key] = key === "turn_id" ? String(value) : value;
      }
      write(
        JSON.stringify({
          timestamp: new Date().toISOString(),
          level: at,
          service: identity.service,
          version: identity.version,
          event,
          message: sanitizeText(message),
          ...top,
          error:
            lifted === undefined
              ? undefined
              : errorRecord(lifted, level === "debug"),
          fields:
            kept === undefined || Object.keys(kept).length === 0
              ? undefined
              : kept,
        }),
      );
    };
  return {
    debug: emit("debug"),
    error: emit("error"),
    info: emit("info"),
    warn: emit("warn"),
  };
}
