import {
  MEMORY_FOLDER_MAX_BYTES,
  MEMORY_FOLDER_MAX_FILES,
} from "@werft-ai/contracts";
import type { MemoryFolderKey } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { lockFolder } from "./folder.ts";
import { memoryFoldersOf } from "./folder-rows.ts";

/**
 * Puts a file from before the folders in the one of `place`, unless it has a
 * revision since `last`, or the folder has a file of its path or no room for
 * it. Only which folder the file is in is written.
 */
export async function putInFolder(
  db: Database,
  agent: { workspaceId: string; agentId: string },
  documentId: string,
  place: MemoryFolderKey,
  last: number,
): Promise<boolean> {
  const [folder] = await memoryFoldersOf(db, agent, [place]);
  if (folder === undefined) return false;
  return db.transaction(async (tx) => {
    await lockFolder(tx, agent.agentId);
    const put = rowsOf<{ id: string }>(
      await tx.execute(sql`
        UPDATE memory_documents d
        SET folder_id = ${folder.id}::uuid, sorted_revision = ${last}::int
        FROM memory_revisions now
        WHERE d.id = ${documentId}::uuid AND d.scope = 'agent' AND d.state = 'active'
          AND now.document_id = d.id AND now.revision = d.current_revision
          AND NOT EXISTS (SELECT 1 FROM memory_revisions r
            WHERE r.document_id = d.id AND r.revision > ${last}::int)
          AND NOT EXISTS (SELECT 1 FROM memory_documents o
            WHERE o.folder_id = ${folder.id}::uuid AND o.path = d.path
              AND o.state = 'active' AND o.id <> d.id)
          AND (SELECT count(*) < ${MEMORY_FOLDER_MAX_FILES}::int
              AND COALESCE(sum(octet_length(b.body)), 0)
                + octet_length(now.body) <= ${MEMORY_FOLDER_MAX_BYTES}::int
            FROM memory_documents o JOIN memory_revisions b
              ON b.document_id = o.id AND b.revision = o.current_revision
            WHERE o.folder_id = ${folder.id}::uuid AND o.state = 'active'
              AND o.id <> d.id)
        RETURNING d.id`),
    );
    return put.length > 0;
  });
}
