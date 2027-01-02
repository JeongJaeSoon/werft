import {
  type Database,
  endLaterWorkOfDeletedAgents,
  endOthersPasswordSessions,
  fillCacheHourWrites,
  keepRepositoryNumbers,
} from "@werft-ai/db";
import { moveWebInputTexts } from "@werft-ai/db/web-input-texts";
import type { StructuredLogger } from "@werft-ai/observability";

/**
 * Rows from before a column that each start brings up to it, in the
 * background; a failed start tries again on the next.
 */
export function runStartPasses(
  db: Database,
  logger: Pick<StructuredLogger, "info" | "warn">,
  passes: {
    fillCacheHourWrites: (db: Database) => Promise<number>;
    endLaterWorkOfDeletedAgents: (db: Database) => Promise<number>;
    endOthersPasswordSessions: (db: Database) => Promise<number>;
    moveWebInputTexts: (db: Database) => Promise<number>;
    keepRepositoryNumbers: (db: Database) => Promise<number>;
  } = {
    fillCacheHourWrites,
    endLaterWorkOfDeletedAgents,
    endOthersPasswordSessions,
    moveWebInputTexts,
    keepRepositoryNumbers,
  },
): void {
  const {
    fillCacheHourWrites,
    endLaterWorkOfDeletedAgents,
    endOthersPasswordSessions,
    moveWebInputTexts,
    keepRepositoryNumbers,
  } = passes;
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
  // Web messages from before a turn row held their text; they are read where
  // they are until they are moved.
  moveWebInputTexts(db).then(
    (inputs) => {
      if (inputs > 0) {
        logger.info("Texts of old web messages moved to their turns", {
          inputs,
        });
      }
    },
    (error: unknown) => {
      logger.warn(
        "Texts of old web messages could not be moved to their turns; the next start tries again",
        { error_name: error instanceof Error ? error.name : typeof error },
      );
    },
  );
  keepRepositoryNumbers(db).then(
    (repositories) => {
      if (repositories > 0) {
        logger.info("GitHub's numbers of repositories kept", { repositories });
      }
    },
    (error: unknown) => {
      logger.warn(
        "GitHub's numbers of repositories could not be kept; the next start tries again",
        { error_name: error instanceof Error ? error.name : typeof error },
      );
    },
  );
}
