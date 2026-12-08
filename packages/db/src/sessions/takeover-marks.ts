import {
  and,
  eq,
  isNotNull,
  isNull,
  ne,
  type SQL,
  type SQLWrapper,
} from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";

/**
 * Marks the open sessions `userId` asked for as waiting for a manager to take
 * them over. `workspaceId` null means every workspace the account is in.
 */
export function markAwaitingTakeover(
  tx: Database,
  userId: string,
  workspaceId: string | null,
) {
  return tx
    .update(sessions)
    .set({ takeoverRequiredAt: DB_NOW, updatedAt: new Date() })
    .where(
      and(
        eq(sessions.createdByUserId, userId),
        workspaceId === null
          ? undefined
          : eq(sessions.workspaceId, workspaceId),
        ne(sessions.admissionState, "closed"),
        isNull(sessions.takeoverRequiredAt),
      ),
    )
    .returning({ id: sessions.id });
}

/**
 * Hands the sessions still waiting for a takeover back to `userId`, in the
 * workspaces `holds` keeps: the caller decides, from the session's workspace
 * column, where that person is live again.
 */
export function releaseAwaitingTakeover(
  tx: Database,
  userId: string,
  workspaceId: string | null,
  holds: (workspace: SQLWrapper) => SQL,
) {
  return tx
    .update(sessions)
    .set({ takeoverRequiredAt: null, updatedAt: new Date() })
    .where(
      and(
        eq(sessions.createdByUserId, userId),
        workspaceId === null
          ? undefined
          : eq(sessions.workspaceId, workspaceId),
        isNotNull(sessions.takeoverRequiredAt),
        holds(sessions.workspaceId),
      ),
    )
    .returning({ id: sessions.id });
}

/**
 * Makes `newRequesterId` the requester of a session waiting for a takeover,
 * under the session's row lock.
 */
export async function takeOverSession(
  tx: Database,
  input: {
    sessionId: string;
    ownerId: string;
    workspaceId: string;
    newRequesterId: string;
  },
): Promise<"taken_over" | "not_found" | "not_awaiting"> {
  const [session] = await tx
    .select({ takeoverRequiredAt: sessions.takeoverRequiredAt })
    .from(sessions)
    .where(
      and(
        eq(sessions.id, input.sessionId),
        eq(sessions.ownerId, input.ownerId),
        eq(sessions.workspaceId, input.workspaceId),
      ),
    )
    .limit(1)
    .for("update");
  if (!session) return "not_found";
  if (session.takeoverRequiredAt === null) return "not_awaiting";
  await tx
    .update(sessions)
    .set({
      createdByUserId: input.newRequesterId,
      takeoverRequiredAt: null,
      updatedAt: new Date(),
    })
    .where(eq(sessions.id, input.sessionId));
  return "taken_over";
}
