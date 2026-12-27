import {
  MEMORY_FILE_FIELDS,
  MEMORY_FILE_OPERATIONS,
  type SessionReader,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  memoryFileReadBy,
  memoryFolderReadBy,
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
    const [row] = rowsOf<{ file: boolean; folder_ids: string[] }>(
      await db.execute(sql`
        SELECT EXISTS (SELECT 1 FROM memory_documents d
            WHERE ${uuidIn(sql`d.id`, documentId === null ? [] : [documentId])}
              AND ${memoryFileReadBy(db, reader, sql`d`)}) AS file,
          ARRAY(SELECT f.id::text FROM memory_folders f
            WHERE ${uuidIn(sql`f.id`, folderIds)}
              AND ${memoryFolderReadBy(db, reader, sql`f.id`)}) AS folder_ids`),
    );
    return {
      file: row?.file === true,
      folderIds: new Set(row?.folder_ids ?? []),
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
