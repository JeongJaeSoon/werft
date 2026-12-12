import { eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { checkpointRestoreChecks, checkpoints } from "../schema.ts";

/**
 * Deletes the checkpoint rows of a session being purged, with the restore
 * checks made of them; their bundle verdicts go by their own key. The rows
 * that name a checkpoint's outputs must be gone first. Returns the
 * checkpoints deleted.
 */
export async function purgeSessionCheckpoints(
  tx: Database,
  sessionId: string,
): Promise<number> {
  await tx
    .delete(checkpointRestoreChecks)
    .where(eq(checkpointRestoreChecks.sessionId, sessionId));
  const gone = await tx
    .delete(checkpoints)
    .where(eq(checkpoints.sessionId, sessionId))
    .returning({ revision: checkpoints.revision });
  return gone.length;
}
