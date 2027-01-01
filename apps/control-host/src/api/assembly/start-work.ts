import { checkStorageCounter, fillSessionParents } from "@werft-ai/db";
import { eventNeutralizer, startNeutralFill } from "../neutral-fields.ts";
import { runStartPasses } from "../start-passes.ts";
import {
  runStorageCounterCheck,
  STORAGE_COUNTER_CHECK_TIMEOUT_MS,
  scheduleStorageCounterCheck,
} from "../storage-counter-check.ts";
import type { Catalog } from "./catalog.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";

export type StartWork = ReturnType<typeof startOnceWork>;

/** What runs once per start, over rows an earlier version wrote. */
export function startOnceWork(parts: Environment & Databases & Catalog) {
  const { logger, db, catalogRegistry } = parts;
  const neutralize = eventNeutralizer(logger);
  startNeutralFill(db, neutralize, logger, () => catalogRegistry.refresh());
  scheduleStorageCounterCheck(() =>
    runStorageCounterCheck(
      () =>
        checkStorageCounter(db, {
          timeoutMs: STORAGE_COUNTER_CHECK_TIMEOUT_MS,
        }),
      logger,
    ),
  );
  runStartPasses(db, logger);
  // Linked sessions from before their parent conversation was kept; each start
  // fills what is left, so one that failed or had no person is tried again.
  fillSessionParents(db).then(
    ({ filled, skipped, failed }) => {
      if (filled > 0) {
        logger.info("Parent conversations filled", { sessions: filled });
      }
      if (skipped.no_person + skipped.no_membership > 0) {
        logger.info("Linked DM sessions left without a parent conversation", {
          no_person: skipped.no_person,
          no_membership: skipped.no_membership,
        });
      }
      for (const { sessionId, error } of failed) {
        logger.warn(
          "A session's parent conversation could not be filled; the next start tries again",
          {
            session_id: sessionId,
            error_name: error instanceof Error ? error.name : typeof error,
          },
        );
      }
    },
    (error: unknown) => {
      logger.warn(
        "Sessions without a parent conversation could not be read; the next start tries again",
        { error_name: error instanceof Error ? error.name : typeof error },
      );
    },
  );
  return { neutralize };
}
