import { inArray } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { memoryMounts } from "../schema.ts";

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
