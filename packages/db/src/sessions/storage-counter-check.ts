import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { INSTALLATION_STORAGE_SCOPE } from "./input-limits.ts";

// pg_try_advisory_xact_lock key: no two replicas scan turns side by side. A
// replica that finds it taken skips that moment's check; one that comes after
// another's correction ended reads the corrected counter.
export const STORAGE_COUNTER_CHECK_LOCK_KEY = 2_271_001;

export type StorageCounterCheck =
  | { outcome: "busy" }
  | {
      outcome: "checked";
      counterBytes: number;
      actualBytes: number;
      /** The counter as written; absent when it matched and was left alone. */
      correctedBytes?: number;
    };

/**
 * Brings the installation's storage counter to the bytes its turns hold, and
 * answers both as they were found. The difference is subtracted rather than
 * the sum written: both are read in one statement, so from one snapshot, and
 * a turn and its charge commit together, so what commits while this waits for
 * the counter's row stays counted once. The turns read is a full scan, so
 * each statement is cut off after `timeoutMs` and the error is thrown as it
 * came.
 */
export async function checkStorageCounter(
  db: Database,
  options: { timeoutMs: number },
): Promise<StorageCounterCheck> {
  const found = await correctStorageCounter(db, options);
  if (found.outcome === "busy" || found.counterBytes >= found.actualBytes) {
    return found;
  }
  // A purge floors the counter at 0, so one that commits while a counter that
  // was too low is being raised leaves it too high. From there no purge
  // reaches the floor, and a second correction is exact. Should it fail, the
  // next day's does the same.
  const again = await correctStorageCounter(db, options).catch(() => null);
  return again?.outcome === "checked" && again.correctedBytes !== undefined
    ? { ...found, correctedBytes: again.correctedBytes }
    : found;
}

function correctStorageCounter(
  db: Database,
  options: { timeoutMs: number },
): Promise<StorageCounterCheck> {
  return db.transaction(async (tx) => {
    // Held to commit: two corrections of one difference would take it twice.
    const [lock] = rowsOf<{ locked: boolean }>(
      await tx.execute(
        sql`SELECT pg_try_advisory_xact_lock(${STORAGE_COUNTER_CHECK_LOCK_KEY}) AS locked`,
      ),
    );
    if (!lock?.locked) return { outcome: "busy" };
    await tx.execute(
      sql.raw(`SET LOCAL statement_timeout = ${Math.trunc(options.timeoutMs)}`),
    );
    const [row] = rowsOf<{ counter: unknown; actual: unknown }>(
      await tx.execute(sql`
        SELECT
          coalesce((SELECT bytes FROM storage_usage WHERE scope = ${INSTALLATION_STORAGE_SCOPE}), 0) AS counter,
          (SELECT coalesce(sum(octet_length(message)), 0) FROM turns) AS actual`),
    );
    const found = {
      outcome: "checked" as const,
      counterBytes: Number(row?.counter ?? 0),
      actualBytes: Number(row?.actual ?? 0),
    };
    const excess = found.counterBytes - found.actualBytes;
    if (excess === 0) return found;
    const [written] = rowsOf<{ bytes: unknown }>(
      await tx.execute(sql`
        INSERT INTO storage_usage (scope, bytes)
        VALUES (${INSTALLATION_STORAGE_SCOPE}, greatest(${-excess}::bigint, 0))
        ON CONFLICT (scope) DO UPDATE
          SET bytes = greatest(storage_usage.bytes - ${excess}::bigint, 0),
            updated_at = now()
        RETURNING bytes`),
    );
    return { ...found, correctedBytes: Number(written?.bytes) };
  });
}
