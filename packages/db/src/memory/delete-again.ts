import { randomUUID } from "node:crypto";
import type { AgentId } from "@werft-ai/contracts";
import {
  type DeletionRecord,
  type MemoryDeletionRecord,
  memoryFileMove,
} from "@werft-ai/platform";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { claimDeletionRecord } from "../deletion-records.ts";
import type { Database } from "../queries.ts";
import { memoryDocuments, memoryRevisions } from "../schema.ts";
import { insertSystemReceipt } from "../sessions/index.ts";
import { folderRows, lockFolder } from "./folder.ts";

type Item = MemoryDeletionRecord["items"][number];

/**
 * Carries out a recorded deletion of agent memory in a restored database,
 * with a receipt for each file it took something from. False when it was
 * already.
 */
export function deleteMemoryAgain(
  db: Database,
  record: MemoryDeletionRecord,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (!(await claimDeletionRecord(tx, record))) return false;
    for (const item of record.items) await deleteItem(tx, record, item);
    return true;
  });
}

async function deleteItem(
  tx: Database,
  record: MemoryDeletionRecord,
  item: Item,
): Promise<void> {
  const [owner] = await tx
    .select({ agentId: memoryDocuments.agentId })
    .from(memoryDocuments)
    .where(
      and(
        eq(memoryDocuments.workspaceId, record.workspace_id),
        eq(memoryDocuments.id, item.document_id),
        inArray(memoryDocuments.scope, ["agent", "folder"]),
      ),
    );
  if (owner?.agentId == null) return;
  const agentId = owner.agentId as AgentId;
  await lockFolder(tx, agentId);
  const doc = (await folderRows(tx, record.workspace_id, agentId)).find(
    (row) => row.id === item.document_id,
  );
  if (doc === undefined || !(await deleteFrom(tx, record.kind, item, doc))) {
    return;
  }
  await tellMemoryDeleted(
    tx,
    { workspaceId: record.workspace_id, agentId },
    { ...item, deletion: record.kind, deleted_at: record.at },
  );
}

/** The receipt of a deletion of memory no person asked for just now. */
export const tellMemoryDeleted = (
  tx: Database,
  { workspaceId, agentId }: { workspaceId: string; agentId: string },
  result: Record<string, unknown> & {
    deletion: DeletionRecord["kind"];
    deleted_at: string;
  },
) =>
  insertSystemReceipt(tx, {
    id: randomUUID(),
    ownerId: workspaceId,
    requestId: null,
    operation: "delete_memory_again",
    targetRef: {
      resource: { kind: "agent", id: agentId },
      workspace_id: workspaceId,
    },
    status: "succeeded",
    result,
  });

/** The receipt of the end of what an agent remembered of a person who left. */
export const tellDepartedMemoryDeleted = (
  tx: Database,
  { workspaceId, userId }: { workspaceId: string; userId: string },
  result: { agent_id: string; memory_files: number },
) =>
  insertSystemReceipt(tx, {
    id: randomUUID(),
    ownerId: workspaceId,
    requestId: null,
    operation: "delete_departed_memory",
    targetRef: { user_id: userId, workspace_id: workspaceId },
    status: "succeeded",
    result,
  });

/** Whether there was anything of the file's left to delete. */
async function deleteFrom(
  tx: Database,
  kind: MemoryDeletionRecord["kind"],
  item: Item,
  doc: Awaited<ReturnType<typeof folderRows>>[number],
): Promise<boolean> {
  const takeOut = async () => {
    const move = memoryFileMove(doc.state, "harvest_delete");
    if (!("current" in move)) return false;
    await tx
      .update(memoryDocuments)
      .set({ state: move.to })
      .where(eq(memoryDocuments.id, doc.id));
    return true;
  };
  switch (kind) {
    case "file_deleted":
      return (doc.currentRevision ?? 0) <= item.up_to_revision && takeOut();
    case "file_purged":
      if (doc.lastRevision > item.up_to_revision) return false;
      await tx.delete(memoryDocuments).where(eq(memoryDocuments.id, doc.id));
      return true;
    case "revision_erased": {
      const erased = await tx
        .update(memoryRevisions)
        // No `erased_by`: the record names nobody.
        .set({ body: "", unmerged: null, erasedAt: sql`now()` })
        .where(
          and(
            eq(memoryRevisions.documentId, doc.id),
            eq(memoryRevisions.revision, item.up_to_revision),
            isNull(memoryRevisions.erasedAt),
          ),
        )
        .returning({ revision: memoryRevisions.revision });
      if (erased.length === 0) return false;
      // The backup may be from when this revision was still the file's.
      if (doc.currentRevision === item.up_to_revision) await takeOut();
      return true;
    }
  }
}
