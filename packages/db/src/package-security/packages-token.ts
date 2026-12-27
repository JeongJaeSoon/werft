import { and, eq, gt, isNull } from "drizzle-orm";
import { agentIdOfRelease } from "../agents/index.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { attempts, sessions, workerCredentials } from "../schema.ts";

/**
 * The session a packages token was given to, by the token's sha256; null for
 * an unknown one and for a token of another purpose. A revoked or expired one
 * counts only where the caller reports what the token already did.
 */
export async function sessionOfPackagesToken(
  db: Database,
  tokenHash: Uint8Array,
  { ended }: { ended: "refused" | "taken" },
) {
  const [row] = await db
    .select({
      attemptId: workerCredentials.attemptId,
      sessionId: sessions.id,
      ownerId: sessions.ownerId,
      releaseId: sessions.agentReleaseId,
      agentId: agentIdOfRelease(sessions.agentReleaseId),
      createdByUserId: sessions.createdByUserId,
      createdByApiKeyId: sessions.createdByApiKeyId,
    })
    .from(workerCredentials)
    .innerJoin(attempts, eq(attempts.id, workerCredentials.attemptId))
    .innerJoin(sessions, eq(sessions.id, attempts.sessionId))
    .where(
      and(
        eq(workerCredentials.tokenHash, tokenHash),
        eq(workerCredentials.purpose, "packages"),
        ...(ended === "taken"
          ? []
          : [
              isNull(workerCredentials.revokedAt),
              gt(workerCredentials.expiresAt, DB_NOW),
            ]),
      ),
    )
    .limit(1);
  return row ?? null;
}
