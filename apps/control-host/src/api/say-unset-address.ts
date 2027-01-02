import type { StructuredLogger } from "@werft-ai/observability";

/**
 * Says once at start that a public address is unset. The start does not wait
 * for the database: a failed read warns that `settings` could not be read and
 * is tried again on a timer. Settles after the first attempt.
 */
export function sayUnsetAddress(
  logger: Pick<StructuredLogger, "warn">,
  settings: string,
  deps: {
    read: () => Promise<string | null>;
    unset: () => void;
    retryMs: number;
  },
): Promise<void> {
  return deps.read().then(
    (address) => {
      if (address === null) deps.unset();
    },
    (error: unknown) => {
      logger.warn(`${settings} could not be read; retrying`, {
        error_name: error instanceof Error ? error.name : typeof error,
      });
      setTimeout(
        () => void sayUnsetAddress(logger, settings, deps),
        deps.retryMs,
      ).unref();
    },
  );
}
