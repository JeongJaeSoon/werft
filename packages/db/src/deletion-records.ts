import {
  MEMORY_DELETION_RECORD_NOT_WRITTEN,
  MEMORY_DELETION_RECORD_UNCONFIRMED,
} from "@werft-ai/contracts";
import {
  appliedRecordId,
  type Deletion,
  type DeletionRecord,
  type DeletionRecordStore,
  type DeletionRecords,
  deletionRecord,
  deletionRecordKey,
  SessionServiceError,
} from "@werft-ai/platform";
import { asc, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { Database } from "./queries.ts";
import { appliedDeletionRecords, pendingDeletionRecords } from "./schema.ts";

/** Whether the record was not applied yet; from then on it is, if `tx` commits. */
export async function claimDeletionRecord(
  tx: Database,
  record: DeletionRecord,
): Promise<boolean> {
  const taken = await tx
    .insert(appliedDeletionRecords)
    .values({ recordId: recordIdOf(record) })
    .onConflictDoNothing()
    .returning({ recordId: appliedDeletionRecords.recordId });
  return taken.length > 0;
}

/** Those of `records` not applied yet, in the order given. */
export async function unappliedOf<R extends DeletionRecord>(
  db: Database,
  records: R[],
): Promise<R[]> {
  if (records.length === 0) return [];
  const rows = await db
    .select({ recordId: appliedDeletionRecords.recordId })
    .from(appliedDeletionRecords)
    .where(inArray(appliedDeletionRecords.recordId, records.map(recordIdOf)));
  const applied = new Set(rows.map((row) => row.recordId));
  return records.filter((record) => !applied.has(recordIdOf(record)));
}

const recordIdOf = (record: DeletionRecord) =>
  appliedRecordId(deletionRecordKey(record));

/**
 * For a deletion carried out again: narrows it to the rows whose `column` is
 * no later than the record's time. Nothing without one.
 */
export const madeBy = (column: string, upTo: string | undefined): SQL =>
  upTo === undefined
    ? sql``
    : sql`AND ${sql.raw(column)} <= ${upTo}::timestamptz`;

/**
 * Writes a deletion down outside the database. The last statement of the
 * deletion's transaction, so the deletion does not stand without its record.
 *
 * The other way round can happen: the record stored and the commit lost. The
 * next start then finishes the deletion, but not over what was written since.
 * The row goes in before the record is stored: a start that finds the record
 * while this transaction is open waits on the row, and does not apply the
 * deletion a second time.
 */
export async function recordDeletion(
  tx: Database,
  records: DeletionRecords,
  deletion: Deletion,
): Promise<void> {
  if (records === "disabled") return;
  const record = deletionRecord(deletion);
  await claimDeletionRecord(tx, record);
  let written: "stored" | "refused";
  try {
    written = await records.write(record);
  } catch (error) {
    const unconfirmed = new SessionServiceError(
      "BACKEND_UNAVAILABLE",
      "Nothing is deleted yet: it is not known whether the object store has the record that keeps a deletion from being undone by a restore. If it does, the next start of the API carries the deletion out",
      { afterSeconds: 5 },
      { reason_code: MEMORY_DELETION_RECORD_UNCONFIRMED },
    );
    unconfirmed.cause = error;
    throw unconfirmed;
  }
  if (written === "refused") {
    throw new SessionServiceError(
      "BACKEND_UNAVAILABLE",
      "Nothing was deleted: the object store refused the record that keeps a deletion from being undone by a restore",
      { afterSeconds: 5 },
      { reason_code: MEMORY_DELETION_RECORD_NOT_WRITTEN },
    );
  }
}

/**
 * Why recordDeletion did not let the deletion stand, null for an error that
 * is not from it. The next deletion would wait as long.
 */
export function deletionRecordNotWritten(error: unknown): string | null {
  if (!(error instanceof SessionServiceError)) return null;
  const reason = (error.details as { reason_code?: unknown } | null)
    ?.reason_code;
  return reason === MEMORY_DELETION_RECORD_NOT_WRITTEN ||
    reason === MEMORY_DELETION_RECORD_UNCONFIRMED
    ? reason
    : null;
}

/**
 * For a deletion that may not wait for the object store: keeps its record in
 * the database, in the deletion's transaction, until storePendingRecord has
 * written it. Null when there is none to write: the installation keeps no
 * object store, or the same deletion was recorded before.
 */
export async function holdDeletionRecord(
  tx: Database,
  records: DeletionRecords,
  deletion: Deletion,
): Promise<DeletionRecord | null> {
  if (records === "disabled") return null;
  const record = deletionRecord(deletion);
  if (!(await claimDeletionRecord(tx, record))) return null;
  await tx
    .insert(pendingDeletionRecords)
    .values({ recordId: recordIdOf(record), body: JSON.stringify(record) });
  return record;
}

/** Writes a held record, after the commit that held it. Again changes nothing. */
export async function storePendingRecord(
  db: Database,
  records: DeletionRecordStore,
  record: DeletionRecord,
): Promise<void> {
  if ((await records.write(record)) === "refused") {
    throw new Error("The object store refused a held deletion record");
  }
  await db
    .delete(pendingDeletionRecords)
    .where(eq(pendingDeletionRecords.recordId, recordIdOf(record)));
}

const PENDING_PER_PASS = 500;

/**
 * Writes the held records the deletion itself could not, oldest first, up to
 * the first the store does not take. Answers how many it wrote and since when
 * the oldest left has waited.
 */
export async function storePendingRecords(
  db: Database,
  records: DeletionRecordStore,
): Promise<{ stored: number; oldestLeft: Date | null; error?: unknown }> {
  const oldest = (limit: number) =>
    db
      .select()
      .from(pendingDeletionRecords)
      .orderBy(asc(pendingDeletionRecords.writtenAt))
      .limit(limit);
  let stored = 0;
  let failed: { error: unknown } | undefined;
  for (const { body } of await oldest(PENDING_PER_PASS)) {
    try {
      await storePendingRecord(db, records, JSON.parse(body));
      stored += 1;
    } catch (error) {
      failed = { error };
      break;
    }
  }
  const [left] = await oldest(1);
  return { stored, oldestLeft: left?.writtenAt ?? null, ...failed };
}
