import { eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessionPushes } from "../schema.ts";

/** Deletes a purged session's push records. Returns the rows deleted. */
export async function purgeSessionPushes(
  tx: Database,
  sessionId: string,
): Promise<number> {
  const pushes = await tx
    .delete(sessionPushes)
    .where(eq(sessionPushes.sessionId, sessionId))
    .returning({ id: sessionPushes.id });
  return pushes.length;
}
