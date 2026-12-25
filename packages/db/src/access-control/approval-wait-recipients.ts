import {
  type UserId,
  type UserLocale,
  WORKSPACE_MANAGER_ROLES,
} from "@werft-ai/contracts";
import { eq, inArray, type SQL, type SQLWrapper, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { users } from "../schema.ts";
import { administers, hasOwner } from "./administers.ts";

/** A missing Slack link alone must never widen the audience. */
export function repositoryNoticeFallback(
  db: Database,
  workspaceId: string | SQLWrapper,
  agentId: string | SQLWrapper,
  role: SQLWrapper,
) {
  return sql`(${inArray(role, WORKSPACE_MANAGER_ROLES)} AND NOT ${hasOwner(db, workspaceId, agentId)})`;
}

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
    additionalCheck?: SQL;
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
    ${to.additionalCheck ?? sql``}
    AND (${to.asRequester}
      OR ${administers(db, sql`m.workspace_id`, sql`m.user_id`, to.agentId)})
)`;

// A session narrowed to its creator, named people or teams is seen by them
// alone, as `sessionVisibleTo` has it; a wider one is left to who may answer.
// The stored scope, not `readScope`: work handed on asks its person alone.
const narrowedShareReaches = (sessionId: SQL, userId: SQL) => sql`EXISTS (
  SELECT 1 FROM sessions s
  LEFT JOIN session_shares sh ON sh.session_id = s.id
  WHERE s.id = ${sessionId} AND (
    coalesce(sh.scope, 'workspace') IN ('workspace', 'private_channel')
    OR s.created_by_user_id = ${userId}
    OR (sh.scope = 'people' AND EXISTS (
      SELECT 1 FROM session_share_targets st
      WHERE st.session_id = s.id AND st.user_id = ${userId}))
    OR (sh.scope = 'team' AND EXISTS (
      SELECT 1 FROM session_share_targets st
      JOIN member_teams mt ON mt.id = st.team_id AND mt.archived_at IS NULL
      JOIN member_team_members mm ON mm.team_id = mt.id AND mm.removed_at IS NULL
      WHERE st.session_id = s.id AND mm.user_id = ${userId}))))`;

/**
 * SQL: the outbox row `row` is an approval wait's direct message or an ended
 * session's (`approval_dm`), and its person (the fourth part of its key) may
 * still be told: see `approvalWaitRecipientHolds`. They still see the session,
 * a private one only whose it is (`RequestPlace.holderUserId`), unless the
 * row names none, whose text says nothing of it; told as the requester, they
 * need not administer the agent.
 */
export const approvalDmRecipientHolds = (db: Database, row: SQL): SQL =>
  approvalWaitRecipientHolds(db, {
    additionalCheck: sql`AND (${row}.session_id IS NULL
      OR ${narrowedShareReaches(sql`${row}.session_id`, sql`m.user_id`)})`,
    workspaceId: sql`${row}.workspace_id`,
    agentId: sql`${row}.agent_id`,
    userId: sql`split_part(${row}.dedupe_key, ':', 4)::uuid`,
    slackUserId: sql`${row}.channel_id`,
    asRequester: sql`${row}.body->>'approver_as' = 'requester'`,
  });

/**
 * SQL: the outbox row `row`, a line to an agent's admin (`agent_admin_dm`),
 * may still go. Only a repository notice can fall back to workspace managers,
 * and only while no live agent administrator exists.
 */
export const agentAdminDmHolds = (db: Database, row: SQL): SQL =>
  approvalWaitRecipientHolds(db, {
    workspaceId: sql`${row}.workspace_id`,
    agentId: sql`${row}.agent_id`,
    userId: sql`split_part(${row}.dedupe_key, ':', 3)::uuid`,
    slackUserId: sql`${row}.channel_id`,
    additionalCheck: sql`AND (
      ${row}.dedupe_key NOT LIKE 'repository-docker:%' OR EXISTS (
        SELECT 1 FROM slack_installations i
        JOIN agents a ON a.workspace_id = i.workspace_id
        JOIN repository_docker_notices n ON n.agent_id = a.id
        WHERE i.id = ${row}.installation_id AND i.team_id = la.external_tenant
          AND i.status = 'verified' AND a.id = ${row}.agent_id
          AND a.workspace_id = m.workspace_id
          AND a.status <> 'archived' AND a.docker_policy = 'repository'
          AND n.cleared_at IS NULL AND ${row}.dedupe_key =
            concat('repository-docker:', a.id, ':', m.user_id, ':',
              (extract(epoch from n.notified_at) * 1000)::bigint, ':', n.repository_id)
      ))`,
    asRequester: sql`(${row}.dedupe_key LIKE 'repository-docker:%'
      AND ${repositoryNoticeFallback(db, sql`m.workspace_id`, sql`${row}.agent_id`, sql`m.role`)})`,
  });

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
