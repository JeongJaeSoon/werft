import type { EgressForwardRead } from "@werft-ai/platform";
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import { agentIdOfRelease } from "../agents/index.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  attempts,
  sessions,
  workerCredentials,
  workspaceEgressDestinations,
} from "../schema.ts";
import { attemptHoldsConditions } from "./fence.ts";

/**
 * The egress proxy's question about one destination, read and never locked:
 * the attempt behind the `egress_report` token must hold its session as an
 * egress refusal's does, and the row is its workspace's, the agent's own
 * first. A row taken away is seen by the next question.
 */
export function createPostgresEgressForwardRead(
  db: Database,
): EgressForwardRead {
  return {
    async find({ tokenHash, host, port }) {
      const [token] = await db
        .select({
          live: sql<boolean>`${isNull(workerCredentials.revokedAt)} AND ${gt(workerCredentials.expiresAt, DB_NOW)}`,
          owns: sql<boolean>`${and(...attemptHoldsConditions("egressDenial", DB_NOW))}`,
          workspaceId: sessions.workspaceId,
          agentId: agentIdOfRelease(sessions.agentReleaseId),
        })
        .from(workerCredentials)
        .innerJoin(attempts, eq(attempts.id, workerCredentials.attemptId))
        .innerJoin(sessions, eq(sessions.id, attempts.sessionId))
        .where(
          and(
            eq(workerCredentials.tokenHash, tokenHash),
            eq(workerCredentials.purpose, "egress_report"),
          ),
        )
        .limit(1);
      if (!token?.live) return { outcome: "invalid_token" };
      if (!token.owns) return { outcome: "stale" };
      // A session of no workspace has no allowed addresses.
      if (token.workspaceId === null) return { outcome: "unlisted" };
      const agentId = token.agentId;
      const [row] = await db
        .select({ network: workspaceEgressDestinations.network })
        .from(workspaceEgressDestinations)
        .where(
          and(
            eq(workspaceEgressDestinations.workspaceId, token.workspaceId),
            eq(workspaceEgressDestinations.host, host),
            eq(workspaceEgressDestinations.port, port),
            agentId === null
              ? isNull(workspaceEgressDestinations.agentId)
              : or(
                  isNull(workspaceEgressDestinations.agentId),
                  eq(workspaceEgressDestinations.agentId, agentId),
                ),
          ),
        )
        .orderBy(sql`${workspaceEgressDestinations.agentId} NULLS LAST`)
        .limit(1);
      return row === undefined
        ? { outcome: "unlisted" }
        : {
            outcome: "listed",
            workspaceId: token.workspaceId,
            network: row.network,
          };
    },
  };
}
