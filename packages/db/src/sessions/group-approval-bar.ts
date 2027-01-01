import { type ApprovalBar, approvalBar } from "@werft-ai/platform";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  createPostgresOutsiderReads,
  createPostgresSessionShareStore,
} from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { pendingRequests } from "../schema.ts";

/**
 * What keeps people from answering what the turn waits on. None while a
 * question is open in it, which an outsider may answer.
 */
export async function groupApprovalBar(
  db: Database,
  {
    workspaceId,
    sessionId,
    turnRowId,
  }: { workspaceId: string; sessionId: string; turnRowId: number },
): Promise<ApprovalBar | undefined> {
  const [question] = await db
    .select({ one: sql<number>`1` })
    .from(pendingRequests)
    .where(
      and(
        eq(pendingRequests.turnId, turnRowId),
        eq(pendingRequests.kind, "question"),
        isNull(pendingRequests.answeredAt),
      ),
    )
    .limit(1);
  if (question !== undefined) return undefined;
  return approvalBar(
    {
      sessions: createPostgresSessionShareStore(db),
      outsiders: createPostgresOutsiderReads(db),
    },
    { workspaceId, sessionId },
  );
}
