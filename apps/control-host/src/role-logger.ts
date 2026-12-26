import {
  createLogger,
  logFormatFromEnv,
  logLevelFromEnv,
  type StructuredLogger,
} from "@werft-ai/observability";

/** A role's logger at LOG_LEVEL; a level or LOG_FORMAT it does not know throws. */
export function roleLogger(
  environment: Readonly<Record<string, string | undefined>>,
): StructuredLogger {
  logFormatFromEnv(environment.LOG_FORMAT);
  return createLogger({ level: logLevelFromEnv(environment.LOG_LEVEL) });
}
