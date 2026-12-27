import {
  type LogFormat,
  type LogLevel,
  type LogRecord,
  logRecord,
  logsAt,
  renderLogRecord,
  resolveLogFormat,
  resolveLogLevel,
} from "@werft-ai/system/log-record";

/**
 * The platform's log line without `@werft-ai/observability`: the proxy's
 * image installs nothing, and copies from `@werft-ai/system` only the files
 * the proxy imports (tests/images.test.ts).
 */

/** The `service` of every line the proxy writes. */
export const PROXY_SERVICE = "werft-egress-proxy";

export const proxyIdentity = (environment: NodeJS.ProcessEnv) => ({
  service: PROXY_SERVICE,
  version: environment.WERFT_VERSION?.trim() || "0.0.0-unknown",
});

/** For what a process did not catch: a LOG_LEVEL that names no level is one of these. */
export const proxyStderrLogger = (environment: NodeJS.ProcessEnv) =>
  createProxyLogger(
    resolveLogLevel(),
    (line) => console.error(line),
    proxyIdentity(environment),
    resolveLogFormat(),
  );

type ProxyLogFields = Readonly<Record<string, unknown>>;

export type ProxyLogger = {
  debug(message: string, fields?: ProxyLogFields): void;
  error(message: string, fields?: ProxyLogFields): void;
  info(message: string, fields?: ProxyLogFields): void;
  warn(message: string, fields?: ProxyLogFields): void;
};

export function createProxyLogger(
  level: LogLevel = "info",
  write: (line: string) => void = (line) => {
    console.log(line);
  },
  identity: { service?: string; version?: string } = {},
  format: LogFormat = "json",
  /** Takes a copy of each record beside the written line; must not throw. */
  forward?: (record: LogRecord) => void,
): ProxyLogger {
  const emit = (at: LogLevel) => (message: string, fields?: ProxyLogFields) => {
    if (!logsAt(level, at)) return;
    const record = logRecord({
      at: new Date(),
      level: at,
      ...identity,
      message,
      fields,
      withStack: level === "debug",
    });
    write(renderLogRecord(record, format));
    forward?.(record);
  };
  return {
    debug: emit("debug"),
    error: emit("error"),
    info: emit("info"),
    warn: emit("warn"),
  };
}
