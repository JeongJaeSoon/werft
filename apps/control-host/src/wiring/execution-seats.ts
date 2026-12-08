import { type Database, recordedExecutionSeats } from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  DEFAULT_EXECUTION_SEATS,
  type ExecutionSeats,
  messageOf,
} from "@werft-ai/platform";

/**
 * The slot count as the scheduler last wrote it, read at each call. Before
 * any pass wrote one, or when the row cannot be read, the default: a read
 * that fails never stops a turn or a line from being counted.
 */
export function executionSeatsOf(
  db: Database,
  logger: StructuredLogger,
): () => Promise<ExecutionSeats> {
  return async () => {
    try {
      return (await recordedExecutionSeats(db)) ?? DEFAULT_EXECUTION_SEATS;
    } catch (error) {
      logger.warn("Execution seats not read; using the default", {
        error: messageOf(error),
      });
      return DEFAULT_EXECUTION_SEATS;
    }
  };
}
