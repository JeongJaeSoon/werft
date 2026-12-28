import {
  MEMORY_FILE_FIELDS,
  MEMORY_FILE_OPERATIONS,
  type SessionReader,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  memoryFileReadBy,
  memoryFolderReadBy,
  oldMemoryReadBy,
  uuidIn,
} from "../access-control/index.ts";
import { receiptRowShown } from "../extensions/index.ts";
import type { Database } from "../queries.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";

/** `SessionReader.memoryFileShown` over Postgres. */
export function memoryFileShownOn(
  db: Database,
): SessionReader["memoryFileShown"] {
  return async (reader, { documentId, folderIds }) => {
    const named = folderIds.filter((id) => id !== null);
    const file = (test: SQL) => sql`EXISTS (SELECT 1 FROM memory_documents d
      WHERE ${uuidIn(sql`d.id`, documentId === null ? [] : [documentId])}
        AND ${test})`;
    const [row] = rowsOf<{
      file: boolean;
      no_folder: boolean;
      folder_ids: string[];
    }>(
      await db.execute(sql`
        SELECT ${file(memoryFileReadBy(db, reader, sql`d`))} AS file,
          ${
            named.length === folderIds.length
              ? sql`false`
              : file(oldMemoryReadBy(db, reader, sql`d`))
          } AS no_folder,
          ARRAY(SELECT f.id::text FROM memory_folders f
            WHERE ${uuidIn(sql`f.id`, named)}
              AND ${memoryFolderReadBy(db, reader, sql`f.id`)}) AS folder_ids`),
    );
    return {
      file: row?.file === true,
      folderIds: new Set([
        ...(row?.folder_ids ?? []),
        ...(row?.no_folder === true ? [null] : []),
      ]),
    };
  };
}

/** The receipt `t` as the audit export prints it, as jsonb. */
export const receiptRowExported = (): SQL => sql`CASE
  WHEN t.operation IN (${sqlLiterals(MEMORY_FILE_OPERATIONS)})
    AND jsonb_typeof(t.result) = 'object'
  THEN jsonb_set(to_jsonb(t), '{result}',
    t.result - ARRAY[${sqlLiterals(MEMORY_FILE_FIELDS)}])
  ELSE ${receiptRowShown()} END`;

/**
 * Sets the receipts of lines that were queued and then not sent right: each is
 * given once for every one of those lines that counts it.
 */
export async function countUntold(
  tx: Database,
  receiptIds: readonly string[],
  postingOff: boolean,
): Promise<void> {
  if (receiptIds.length === 0) return;
  const ids = sql`${`{${receiptIds.join(",")}}`}::uuid[]`;
  // In id order, as two channels' lines may count the same receipts.
  await tx.execute(sql`
    SELECT 1 FROM receipts WHERE id = ANY(${ids}) ORDER BY id FOR UPDATE`);
  await tx.execute(sql`
    UPDATE receipts r SET result = r.result || jsonb_build_object(
      'told_channels', (r.result ->> 'told_channels')::int - n.lines,
      'posting_off_channels', (r.result ->> 'posting_off_channels')::int
        + CASE WHEN ${postingOff} THEN n.lines ELSE 0 END)
    FROM (SELECT id, count(*)::int AS lines FROM unnest(${ids}) id GROUP BY id) n
    WHERE r.id = n.id AND r.result ? 'told_channels'`);
}
