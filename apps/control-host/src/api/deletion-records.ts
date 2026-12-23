import { applyDeletionRecords, type Database } from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  DELETION_RECORDS_PREFIX,
  type DeletionRecordStore,
  type DeletionRecords,
  deletionRecordKey,
} from "@werft-ai/platform";
import type { CheckpointObjectStore } from "@werft-ai/runtime-core";
import {
  isObjectStoreRefusal,
  isObjectStoreUnreachable,
} from "@werft-ai/storage";
import type { StartupWait } from "./startup-wait.ts";

/**
 * How long a deletion's transaction waits for its record to be stored. It
 * holds the agent's memory folder and a pooled connection meanwhile: shorter
 * than the pool lets others wait for a connection (`LINE_STALL_MS`), so that
 * a store that does not answer fails deletions and nothing else.
 */
export const DELETION_RECORD_WRITE_MS = 4_000;

/** The deletion records in the checkpoint bucket. */
export function deletionRecordStore(
  objects: Pick<CheckpointObjectStore, "get" | "list" | "putImmutable">,
  logger: Pick<StructuredLogger, "warn">,
  writeMs = DELETION_RECORD_WRITE_MS,
): DeletionRecordStore {
  return {
    async write(record) {
      const key = deletionRecordKey(record);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const stored = await Promise.race([
          // The key ends with a hash of what the record says.
          objects.putImmutable(
            key,
            new TextEncoder().encode(JSON.stringify(record)),
            { contentAddressed: true },
          ),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`No answer within ${writeMs} ms`)),
              writeMs,
            );
          }),
        ]);
        if (stored.outcome !== "conflict") return "stored";
        logger.warn(
          "Another object is stored under a deletion record's key, so the deletion was refused",
          { key },
        );
        return "refused";
      } catch (error) {
        const refused = isObjectStoreRefusal(error);
        logger.warn(
          refused
            ? "The object store refused a deletion record, so the deletion was refused"
            : "It is not known whether the object store has a deletion record, so the deletion was not made; the next start makes it if the record is there",
          { key, ...(error instanceof Error ? { error } : {}) },
        );
        if (refused) return "refused";
        throw error;
      } finally {
        clearTimeout(timer);
      }
    },
    list: () => objects.list(DELETION_RECORDS_PREFIX),
    async read(key) {
      const body = await objects.get(key);
      if (body === undefined) {
        throw new Error(`Deletion record ${key} was listed but is gone`);
      }
      return new TextDecoder().decode(body);
    },
  };
}

/**
 * The deletion records for this API, once every deletion they hold that the
 * database lacks is carried out again: a database restored from an older
 * backup has back what was deleted since. Runs before the API takes a
 * request, so nobody reads it.
 */
export async function deletionRecordsAtStart(deps: {
  /** Absent where the installation keeps no object store. */
  objects: Parameters<typeof deletionRecordStore>[0] | undefined;
  db: Database;
  startupWait: StartupWait;
  logger: Pick<StructuredLogger, "warn">;
}): Promise<DeletionRecords> {
  const { db, logger, objects } = deps;
  if (objects === undefined) {
    logger.warn(
      "The object store is disabled, so deletions of agent memory leave no record: restoring a backup brings back memory deleted after it",
      {},
    );
    return "disabled";
  }
  const records = deletionRecordStore(objects, logger);
  const wait = <T>(step: () => Promise<T>) =>
    deps.startupWait("object store", step, isObjectStoreUnreachable);
  const applied = await applyDeletionRecords(
    db,
    { read: (key) => wait(() => records.read(key)) },
    await wait(records.list),
    (key) =>
      logger.warn(
        "A deletion record could not be read by this release and was not applied; what it deleted may be back",
        { key },
      ),
  );
  if (applied > 0) {
    logger.warn(
      "Deletions of agent memory that this database did not have were carried out again, as after a restore from an older backup",
      { records: applied },
    );
  }
  return records;
}
