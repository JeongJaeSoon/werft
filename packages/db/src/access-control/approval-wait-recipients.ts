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

/**
 * SQL: the outbox row `row` is an approval wait's direct message
 * (`approval_dm`), and its person (the fourth part of its key) may still be
 * told: see `approvalWaitRecipientHolds`. Told as the requester, they need
 * not administer the agent.
 */
export const approvalDmRecipientHolds = (db: Database, row: SQL): SQL =>
  approvalWaitRecipientHolds(db, {
    workspaceId: sql`${row}.workspace_id`,
    agentId: sql`${row}.agent_id`,
    userId: sql`split_part(${row}.dedupe_key, ':', 4)::uuid`,
    slackUserId: sql`${row}.channel_id`,
    asRequester: sql`${row}.body->>'approver_as' = 'requester'`,
  });

/**
 * SQL: the outbox row `row` is a direct message to a person that is no part
 * of a session's thread, and it may still go: an approval wait's
 * (`approval_dm`), or the line to an agent's admin (`agent_admin_dm`) while
 * that person (the third part of its key) still administers the agent, as a
 * live member with the Slack account it goes to still linked.
 */
export const personalDmGoes = (db: Database, row: SQL): SQL => sql`(
  ${row}.kind = 'approval_dm'
  OR CASE WHEN ${row}.kind = 'agent_admin_dm' THEN ${approvalWaitRecipientHolds(
    db,
    {
      workspaceId: sql`${row}.workspace_id`,
      agentId: sql`${row}.agent_id`,
      userId: sql`split_part(${row}.dedupe_key, ':', 3)::uuid`,
      slackUserId: sql`${row}.channel_id`,
      asRequester: sql`false`,
    },
  )} ELSE false END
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
