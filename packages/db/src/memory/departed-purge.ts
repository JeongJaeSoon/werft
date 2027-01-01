import type {
  DeletionRecords,
  MemoryFolderPurgeRecord,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  departedPastKeeping,
  folderOfFile,
  holdPastKeeping,
} from "../access-control/index.ts";
import { dbNow } from "../db-clock.ts";
import {
  claimDeletionRecord,
  holdDeletionRecord,
  madeBy,
} from "../deletion-records.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  tellDepartedMemoryDeleted,
  tellMemoryDeleted,
} from "./delete-again.ts";
import { lockFolder } from "./folder.ts";

type Folder = { workspaceId: string; agentId: string; folderId: string };

const inFolder = (folder: SQL) =>
  sql`d.folder_id = ${folder} AND ${folderOfFile(sql`d`)} IS NOT NULL`;

/** Deletes the folder's files and refusals, under its agent's lock. */
async function deleteFolderFiles(
  tx: Database,
  { workspaceId, agentId, folderId }: Folder,
  upTo?: string,
): Promise<{ files: number; rows: number }> {
  const files = rowsOf<{ state: string }>(
    await tx.execute(sql`
      DELETE FROM memory_documents d
      WHERE d.workspace_id = ${workspaceId}::uuid
        AND d.agent_id = ${agentId}::uuid
        AND ${inFolder(sql`${folderId}::uuid`)} ${madeBy("d.created_at", upTo)}
      RETURNING d.state`),
  );
  const refusals = rowsOf(
    await tx.execute(sql`
      DELETE FROM memory_harvest_refusals
      WHERE workspace_id = ${workspaceId}::uuid
        AND folder_id = ${folderId}::uuid ${madeBy("first_at", upTo)}
      RETURNING 1`),
  );
  await tx.execute(sql`
    DELETE FROM memory_unsaved_files
    WHERE folder_id = ${folderId}::uuid ${madeBy("created_at", upTo)}`);
  return {
    // One the agent had deleted itself still had its text, and is not counted.
    files: files.filter(({ state }) => state !== "deleted").length,
    rows: files.length + refusals.length,
  };
}

/**
 * Deletes what agents remember of a person alone, of those disabled past the
 * days it is kept, each agent's in a transaction of its own. A person enabled
 * meanwhile keeps theirs. Answers how many files went.
 */
export async function purgeDepartedMemory(
  db: Database,
  records: DeletionRecords,
): Promise<number> {
  const theirs = sql`f.kind = 'person' AND f.workspace_id = memberships.workspace_id
    AND f.user_id = memberships.user_id
    AND (EXISTS (SELECT 1 FROM memory_documents d
        WHERE d.agent_id = f.agent_id AND ${inFolder(sql`f.id`)})
      OR EXISTS (SELECT 1 FROM memory_harvest_refusals r
        WHERE r.agent_id = f.agent_id AND r.folder_id = f.id))`;
  const people = await departedPastKeeping(
    db,
    sql`EXISTS (SELECT 1 FROM memory_folders f WHERE ${theirs})`,
  );
  let deleted = 0;
  for (const person of people) {
    const { workspaceId, userId } = person;
    const folders = rowsOf<{ id: string; agent_id: string }>(
      await db.execute(sql`
        SELECT id, agent_id FROM memory_folders
        WHERE kind = 'person' AND workspace_id = ${workspaceId}::uuid
          AND user_id = ${userId}::uuid ORDER BY agent_id`),
    );
    for (const { id: folderId, agent_id: agentId } of folders) {
      deleted += await db.transaction(async (tx) => {
        await lockFolder(tx, agentId);
        if (!(await holdPastKeeping(tx, person))) return 0;
        const folder = { workspaceId, agentId, folderId };
        const { files, rows } = await deleteFolderFiles(tx, folder);
        if (rows === 0) return 0;
        await tellDepartedMemoryDeleted(tx, person, {
          agent_id: agentId,
          memory_files: files,
        });
        await holdDeletionRecord(tx, records, {
          workspace_id: workspaceId,
          kind: "memory_folder_purged",
          at: await dbNow(tx),
          agent_id: agentId,
          folder_id: folderId,
        });
        return files;
      });
    }
  }
  return deleted;
}

/**
 * Carries the deletion out in a restored database. What was written after it
 * stays. False when it was already.
 */
export function purgeMemoryFolderAgain(
  db: Database,
  record: MemoryFolderPurgeRecord,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (!(await claimDeletionRecord(tx, record))) return false;
    await lockFolder(tx, record.agent_id);
    const folder = {
      workspaceId: record.workspace_id,
      agentId: record.agent_id,
      folderId: record.folder_id,
    };
    const { files, rows } = await deleteFolderFiles(tx, folder, record.at);
    if (rows > 0) {
      await tellMemoryDeleted(tx, folder, {
        deletion: record.kind,
        deleted_at: record.at,
        memory_files: files,
      });
    }
    return true;
  });
}
