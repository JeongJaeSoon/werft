import { and, eq, sql } from "drizzle-orm";
import { workspaceStoppedOf } from "../access-control/index.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { attempts, sessions } from "../schema.ts";
import { egressStopped, lastHandedTurn } from "./egress-turn.ts";
import { attemptHoldsConditions } from "./fence.ts";

/**
 * Whether the attempt may make a provider call now, judged as the egress
 * check of its token judges it: for a caller that names the attempt and
 * holds no token. One plain read, no row lock.
 */
export async function attemptMayCallProvider(
  tx: Database,
  { sessionId, attemptId }: { sessionId: string; attemptId: string },
): Promise<boolean> {
  const [row] = await tx
    .select({
      holds: sql<boolean>`${and(...attemptHoldsConditions("egressDenial", DB_NOW))}`,
      workspaceStopped: workspaceStoppedOf(sql`${sessions.workspaceId}`),
      sourceDeletedAt: sessions.sourceDeletedAt,
      stopAskedAt: attempts.stopAskedAt,
      lastTurn: lastHandedTurn(sessions.id, attempts.id),
    })
    .from(attempts)
    .innerJoin(sessions, eq(sessions.id, attempts.sessionId))
    .where(and(eq(attempts.id, attemptId), eq(sessions.id, sessionId)))
    .limit(1);
  return (
    row !== undefined &&
    row.holds &&
    !row.workspaceStopped &&
    !egressStopped("provider", row)
  );
}
