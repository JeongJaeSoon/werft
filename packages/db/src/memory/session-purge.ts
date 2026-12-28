import { and, eq, inArray, notExists, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  memoryDocuments,
  memoryHarvestAnswers,
  memoryHarvestRefusals,
  memoryMounts,
} from "../schema.ts";

/**
 * Deletes what the sessions tried to write to the memory and did not, for a
 * deletion of their conversation. A refusal under the path of a file that is
 * there stays: the file's own page tells by it why a revision was held.
 */
export async function forgetUntakenOf(
  tx: Database,
  sessionIds: readonly string[],
): Promise<void> {
  const ids = [...sessionIds];
  await tx
    .delete(memoryHarvestAnswers)
    .where(inArray(memoryHarvestAnswers.sessionId, ids));
  await tx.delete(memoryHarvestRefusals).where(
    and(
      inArray(memoryHarvestRefusals.sessionId, ids),
      notExists(
        tx
          .select({ id: memoryDocuments.id })
          .from(memoryDocuments)
          .where(
            and(
              eq(memoryDocuments.agentId, memoryHarvestRefusals.agentId),
              // Another folder's file of the path is not the one refused. A
              // refusal for no folder is an old file's, whichever folder that
              // is in by now.
              sql`CASE WHEN ${memoryHarvestRefusals.folderId} IS NULL
                THEN ${memoryDocuments.scope} = 'agent'
                ELSE ${memoryDocuments.folderId} = ${memoryHarvestRefusals.folderId} END`,
              eq(memoryDocuments.path, memoryHarvestRefusals.path),
            ),
          ),
      ),
    ),
  );
}

/**
 * Deletes the record of what the attempts of a session being purged were
 * mounted with. The memory files and their revisions stay. Returns the rows
 * deleted.
 */
export async function forgetMountsOf(
  tx: Database,
  attemptIds: readonly string[],
): Promise<number> {
  if (attemptIds.length === 0) return 0;
  const gone = await tx
    .delete(memoryMounts)
    .where(inArray(memoryMounts.attemptId, [...attemptIds]))
    .returning({ attemptId: memoryMounts.attemptId });
  return gone.length;
}
