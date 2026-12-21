import type { UserId, UserLocale } from "@werft-ai/contracts";
import { eq, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { users } from "../schema.ts";
import { administers } from "./administers.ts";

/**
 * SQL: the person a direct message about an approval wait goes to is still an
 * active member of the workspace with that Slack account linked, and, unless
 * told as the requester, still the agent's admin.
 */
export const approvalWaitRecipientHolds = (
  db: Database,
  to: {
    workspaceId: SQL;
    agentId: SQL;
    userId: SQL;
    slackUserId: SQL;
    asRequester: SQL;
  },
): SQL => sql`EXISTS (
  SELECT 1 FROM memberships m
  JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL
  JOIN linked_accounts la ON la.user_id = m.user_id
    AND la.workspace_id = m.workspace_id
    AND la.provider = 'slack'
    AND la.status = 'active'
    AND la.external_user_id = ${to.slackUserId}
  WHERE m.workspace_id = ${to.workspaceId}
    AND m.user_id = ${to.userId}
    AND m.disabled_at IS NULL
    AND (${to.asRequester}
      OR ${administers(db, sql`m.workspace_id`, sql`m.user_id`, to.agentId)})
)`;

/** The language a person reads in, or null when they chose none. */
export async function userLocale(
  db: Database,
  userId: UserId,
): Promise<UserLocale | null> {
  const [row] = await db
    .select({ locale: users.locale })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return (row?.locale as UserLocale | null | undefined) ?? null;
}
