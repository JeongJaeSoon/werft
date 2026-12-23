import { type Database, storePendingRecords } from "@werft-ai/db";
import type { DeletionRecords } from "@werft-ai/platform";
import type { ReconcilerLogger } from "./reconcile.ts";

/**
 * Writes the records of deletions made while the object store did not answer.
 * One still waiting is warned of on every pass, with the time since when a
 * restore from an older backup would undo a deletion. Nothing here fails the
 * pass.
 */
export async function runPendingDeletionRecords(input: {
  db: Database;
  logger: ReconcilerLogger;
  records: DeletionRecords;
}): Promise<void> {
  const { db, logger, records } = input;
  if (records === "disabled") return;
  const { stored, oldestLeft, error } = await storePendingRecords(db, records);
  if (stored > 0) {
    logger.info("Waiting deletion records written to the object store", {
      records: stored,
    });
  }
  if (oldestLeft !== null) {
    logger.warn(
      "Deletion records still wait to be written to the object store; a restore from a backup would undo those deletions",
      {
        oldest_at: oldestLeft.toISOString(),
        ...(error === undefined ? {} : { error: String(error) }),
      },
    );
  }
}
