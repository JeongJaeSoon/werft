import { sanitizeFields, sanitizeText } from "./redaction.ts";

/**
 * A small logger instead of `@werft-ai/observability`: the proxy's
 * image copies only its own directory and installs nothing
 * (tests/images.test.ts), so it carries no workspace dependency. It masks by
 * the platform's rules all the same (`./redaction.ts`), and the
 * record shape matches the platform logger's so the lines parse the same way.
 */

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
      const kept: Record<string, unknown> | undefined =
        fields === undefined ? undefined : { ...sanitizeFields(fields) };
      const event = typeof kept?.event === "string" ? kept.event : undefined;
      if (event !== undefined) delete kept?.event;
      write(
        JSON.stringify({
          timestamp: new Date().toISOString(),
          level: at,
          service: identity.service,
          version: identity.version,
          event,
          message: sanitizeText(message),
          fields: kept,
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
