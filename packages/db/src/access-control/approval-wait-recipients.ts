import type { UserId, UserLocale } from "@werft-ai/contracts";
import { ADDRESS_DM_TO, rolesHolding } from "@werft-ai/platform";
import { eq, inArray, type SQL, type SQLWrapper, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { users } from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { memberNow } from "./linked-slack-accounts.ts";
import {
  agentNamedInSession,
  hasAgentRelation,
  someoneHolds,
  workspaceAdmin,
} from "./relations.ts";
import {
  behindPrivateChannel,
  scopeOfShare,
  shareScope,
} from "./session-shares.ts";
import { sessionShownToPerson } from "./session-shown-to-person.ts";

/** A missing Slack link alone must never widen the audience. */
export function repositoryNoticeFallback(
  db: Database,
  workspaceId: string | SQLWrapper,
  agentId: string | SQLWrapper,
  role: SQLWrapper,
) {
  return sql`(${inArray(role, rolesHolding("agent.manage"))} AND NOT ${someoneHolds(db, workspaceId, agentId, "manager")})`;
}

/**
 * SQL: the active member `m` is still what they are told as (`as`): the
 * requester needs nothing more, a workspace owner that role, and anyone else
 * to administer the agent.
 */
const standsAs = (db: Database, as: SQL, agentId: SQL): SQL => sql`CASE ${as}
  WHEN 'requester' THEN true
  WHEN 'workspace_admin' THEN ${inArray(sql`m.role`, rolesHolding("agent.manage"))}
  ELSE ${hasAgentRelation(db, sql`m.workspace_id`, sql`m.user_id`, agentId, "team_member")} END`;

/**
 * SQL: a person told of something in the console's inbox may be told of it
 * now, by the rule a direct message is held to as it goes
 * (`approvalDmRecipientHolds`), a Slack account aside.
 */
export const noticeRecipientHolds = (
  db: Database,
  to: { workspaceId: SQL; agentId: SQL; userId: SQL; as: SQL },
): SQL => sql`EXISTS (
  SELECT 1 FROM memberships m
  JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL
  WHERE m.workspace_id = ${to.workspaceId}
    AND m.user_id = ${to.userId}
    AND m.disabled_at IS NULL
    AND ${standsAs(db, to.as, to.agentId)}
)`;

/**
 * SQL: the person a direct message about an approval wait goes to is still an
 * active member of the workspace with that Slack account linked, and of the
 * `standing` it was written for.
 */
export const approvalWaitRecipientHolds = (to: {
  workspaceId: SQL;
  userId: SQL;
  slackUserId: SQL;
  standing: SQL;
  additionalCheck?: SQL;
}): SQL => sql`EXISTS (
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
    AND ${to.standing}
)`;

// A session narrowed to its creator, named people or teams is seen by them
// alone, as `sessionVisibleTo` has it; a wider one is left to who may answer.
// The stored scope, not `readScope`: work handed on asks its person alone.
const narrowedShareReaches = (sessionId: SQL, userId: SQL) => sql`EXISTS (
  SELECT 1 FROM sessions s
  LEFT JOIN session_shares sh ON sh.session_id = s.id
  WHERE s.id = ${sessionId} AND (
    coalesce(${scopeOfShare(sql`sh`)}, 'workspace') IN ('workspace', 'private_channel')
    OR s.created_by_user_id = ${userId}
    OR (${scopeOfShare(sql`sh`)} = 'people' AND EXISTS (
      SELECT 1 FROM session_share_targets st
      WHERE st.session_id = s.id AND st.user_id = ${userId}))
    OR (${scopeOfShare(sql`sh`)} = 'team' AND EXISTS (
      SELECT 1 FROM session_share_targets st
      JOIN member_teams mt ON mt.id = st.team_id AND mt.archived_at IS NULL
      JOIN member_team_members mm ON mm.team_id = mt.id AND mm.removed_at IS NULL
      WHERE st.session_id = s.id AND mm.user_id = ${userId}))))`;

// Work of a private channel is told in a direct message only where the row
// names the channels its person has to be in (`member_of`), which the sender
// asks Slack: read as it goes, so a channel made private since holds it too.
// Work of one person's own is that person's wherever it was asked.
const keptToChannel = (row: SQL) => sql`(${row}.body->'member_of' IS NOT NULL
  OR NOT EXISTS (SELECT 1 FROM sessions
    WHERE sessions.id = ${row}.session_id
      AND sessions.handed_by_agent_id IS NULL
      AND ${shareScope} <> 'private'
      AND ${behindPrivateChannel}))`;

/**
 * SQL: the outbox row `row` is an approval wait's direct message or an ended
 * session's (`approval_dm`), and its person (the fourth part of its key) may
 * still be told: see `approvalWaitRecipientHolds`. They still see the session,
 * a private one only whose it is (`RequestPlace.holderUserId`), unless the
 * row names none, whose text says nothing of it; told as the requester, they
 * need not administer the agent.
 */
export const approvalDmRecipientHolds = (db: Database, row: SQL): SQL =>
  approvalWaitRecipientHolds({
    additionalCheck: sql`AND (${row}.session_id IS NULL
      OR (${narrowedShareReaches(sql`${row}.session_id`, sql`m.user_id`)}
        AND ${keptToChannel(row)}))`,
    workspaceId: sql`${row}.workspace_id`,
    userId: sql`split_part(${row}.dedupe_key, ':', 4)::uuid`,
    slackUserId: sql`${row}.channel_id`,
    standing: standsAs(
      db,
      sql`${row}.body->>'approver_as'`,
      sql`${row}.agent_id`,
    ),
  });

/**
 * SQL: who may be told what became of the addresses they asked for an agent:
 * a member now, told of the agent.
 */
export const addressAskerTold = (
  db: Database,
  who: { workspaceId: SQL; userId: SQL; agentId: SQL },
): SQL => sql`(${memberNow(who.workspaceId, who.userId)}
  AND ${agentNamedInSession(db, who.workspaceId, { userId: who.userId }, who.agentId)})`;

/** SQL: the person manages the agent, or owns the workspace. */
export const managesAgent = (
  db: Database,
  who: { workspaceId: SQL; userId: SQL; agentId: SQL },
): SQL => sql`(${workspaceAdmin(db, who.workspaceId, who.userId)}
  OR ${hasAgentRelation(db, who.workspaceId, who.userId, who.agentId, "manager")})`;

/**
 * SQL: the member, called in a thread of the channel `channelId`, may open the
 * session on the web: they are in that channel.
 */
export const sessionPageOpens = (
  db: Database,
  who: { workspaceId: SQL; userId: SQL; sessionId: SQL; channelId: SQL },
): SQL => sql`(${memberNow(who.workspaceId, who.userId)}
  AND ${sessionShownToPerson(db, {
    ...who,
    presentIn: (conversationId) => sql`EXISTS (SELECT 1 FROM conversations ic
      WHERE ic.id = ${conversationId} AND ic.channel_id = ${who.channelId})`,
  })})`;

const TO_ASKER = Object.values(ADDRESS_DM_TO).flatMap(({ key, to }) =>
  to === "asker" ? [`${key}%`] : [],
);

// An owner's answer goes to whoever still manages the agent, or still sees the
// session they asked it from. The sender asks Slack of the channels in
// `member_of`, and no other private one lets them in.
const addressDmHolds = (db: Database, row: SQL) => {
  const who = {
    workspaceId: sql`m.workspace_id`,
    userId: sql`m.user_id`,
    agentId: sql`${row}.agent_id`,
  };
  return sql`(${addressAskerTold(db, who)}
    AND (${row}.dedupe_key LIKE ANY(ARRAY[${sqlLiterals(TO_ASKER)}])
      OR ${managesAgent(db, who)}
      OR ${sessionShownToPerson(db, {
        sessionId: sql`(${row}.body->>'asked_in_session_id')::uuid`,
        userId: who.userId,
        presentIn: (conversationId) => sql`EXISTS (
          SELECT 1 FROM conversations ic
          JOIN jsonb_array_elements(${row}.body->'member_of'->'channels') named
            ON named->>'channel_id' = ic.channel_id
          WHERE ic.id = ${conversationId})`,
      })}))`;
};

const agentAdminDmTo = (db: Database, row: SQL) => ({
  workspaceId: sql`${row}.workspace_id`,
  userId: sql`split_part(${row}.dedupe_key, ':', 3)::uuid`,
  slackUserId: sql`${row}.channel_id`,
  standing: sql`CASE WHEN ${row}.dedupe_key LIKE 'address-requests-%'
    THEN ${addressDmHolds(db, row)}
    ELSE ((${row}.dedupe_key LIKE 'repository-docker:%'
    AND ${repositoryNoticeFallback(db, sql`m.workspace_id`, sql`${row}.agent_id`, sql`m.role`)})
    OR ${hasAgentRelation(db, sql`m.workspace_id`, sql`m.user_id`, sql`${row}.agent_id`, "manager")}) END`,
});

/**
 * SQL: the outbox row `row`, a line to an agent's manager (`agent_admin_dm`),
 * may still go. Only a repository notice can fall back to workspace owners,
 * and only while no live agent manager exists. One telling what became of the
 * addresses a person asked for goes to them as the asker.
 */
export const agentAdminDmHolds = (db: Database, row: SQL): SQL =>
  approvalWaitRecipientHolds({
    ...agentAdminDmTo(db, row),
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
  });

/**
 * SQL: whoever the sent `agent_admin_dm` row `row` went to is still one it
 * would go to, by the Slack account it went to: nobody else is told more in it.
 */
export const agentAdminDmReaderHolds = (db: Database, row: SQL): SQL =>
  approvalWaitRecipientHolds({
    ...agentAdminDmTo(db, row),
    additionalCheck: sql`AND EXISTS (
      SELECT 1 FROM slack_installations i
      WHERE i.id = ${row}.installation_id AND i.team_id = la.external_tenant)`,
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
