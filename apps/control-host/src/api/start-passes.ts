import {
  type Database,
  endLaterWorkOfDeletedAgents,
  endOthersPasswordSessions,
  fillCacheHourWrites,
  moveSummaryLinks,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";

/**
 * Rows from before a column that each start brings up to it, in the
 * background; a failed start tries again on the next.
 */
export function runStartPasses(
  db: Database,
  logger: Pick<StructuredLogger, "info" | "warn">,
  passes: {
    moveSummaryLinks: (db: Database) => Promise<number>;
    fillCacheHourWrites: (db: Database) => Promise<number>;
    endLaterWorkOfDeletedAgents: (db: Database) => Promise<number>;
    endOthersPasswordSessions: (db: Database) => Promise<number>;
  } = {
    moveSummaryLinks,
    fillCacheHourWrites,
    endLaterWorkOfDeletedAgents,
    endOthersPasswordSessions,
  },
): void {
  const {
    moveSummaryLinks,
    fillCacheHourWrites,
    endLaterWorkOfDeletedAgents,
    endOthersPasswordSessions,
  } = passes;
  // Links from before the posting columns: each start moves the `summary` ones
  // left, so a failed start tries again on the next.
  moveSummaryLinks(db).then(
    (moved) => {
      if (moved > 0)
        logger.info("Summary session links moved", { links: moved });
    },
    (error: unknown) => {
      logger.warn(
        "Summary session links could not be moved; the next start tries again",
        { error_name: error instanceof Error ? error.name : typeof error },
      );
    },
  );
  // Session and model pairs from before the 1-hour cache column; the usage
  // breakdown reads their calls until they are filled.
  fillCacheHourWrites(db).then(
    (filled) => {
      if (filled > 0) {
        logger.info("1-hour cache writes filled", { pairs: filled });
      }
    },
    (error: unknown) => {
      logger.warn(
        "1-hour cache writes could not be filled; the next start tries again",
        { error_name: error instanceof Error ? error.name : typeof error },
      );
    },
  );
  // Agents a release deleted without ending what they would do later.
  endLaterWorkOfDeletedAgents(db).then(
    (agents) => {
      if (agents > 0) {
        logger.info("Routines and reminders of deleted agents ended", {
          agents,
        });
      }
    },
    (error: unknown) => {
      logger.warn(
        "Routines and reminders of deleted agents could not be ended; the next start tries again",
        { error_name: error instanceof Error ? error.name : typeof error },
      );
    },
  );
  // An upgrade while passwords are closed moves the emergency login.
  endOthersPasswordSessions(db).then(
    (sessions) => {
      if (sessions > 0) {
        logger.info("Password sessions ended while passwords are closed", {
          sessions,
        });
      }
    },
    (error: unknown) => {
      logger.warn(
        "Password sessions could not be ended while passwords are closed; the next start tries again",
        { error_name: error instanceof Error ? error.name : typeof error },
      );
    },
  );
}
