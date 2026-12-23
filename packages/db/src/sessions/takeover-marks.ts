import {
  and,
  eq,
  isNotNull,
  isNull,
  ne,
  type SQL,
  type SQLWrapper,
  sql,
} from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { shareScopeOf } from "./session-projections.ts";

/**
 * Freezes the open private sessions `userId` asked for: they take no input,
 * and a manager may only end them. Sessions others can reach go on.
 * `workspaceId` null means every workspace the account is in.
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
        sql`${shareScopeOf("sessions")} = 'private'`,
      ),
    )
    .returning({ id: sessions.id });
}

/**
 * Unfreezes `userId`'s sessions, in the workspaces `holds` keeps: the caller
 * decides, from the session's workspace column, where that person is live
 * again.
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
