import {
  createLogger,
  logLevelFromEnv,
  type StructuredLogger,
} from "@werft-ai/observability";

/** A role's logger at LOG_LEVEL; a level it does not know throws. */
export function roleLogger(
  environment: Readonly<Record<string, string | undefined>>,
): StructuredLogger {
  return createLogger({ level: logLevelFromEnv(environment.LOG_LEVEL) });
}
