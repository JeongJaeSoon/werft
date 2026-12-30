import { type SQL, sql } from "drizzle-orm";
import { agentIdOfRelease } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { conversations, sessions } from "../schema.ts";
import { sessionCleanedUp } from "../sessions/index.ts";
import { codeChannelOpenTo } from "./code-channel-door.ts";
import { channelKindOf } from "./conversation-visibility.ts";
import { agentUsable } from "./relations.ts";
import {
  andOfGiver,
  inPublicChannel,
  sharedWithPerson,
  shareScope,
} from "./session-shares.ts";
import {
  openedToTeamAt,
  openToWorkspace,
  personInsideTeamAt,
} from "./session-team.ts";

/**
 * SQL: `sessionShownTo` of the session `sessionId`, for a member the enclosing
 * query reads: the same door and share, asked where no viewer was read before.
 * `presentIn` says of a conversation's id whether they are in that private
 * channel now, which only Slack can tell.
 */
export function sessionShownToPerson(
  db: Database,
  who: {
    sessionId: SQL;
    userId: SQL;
    presentIn: (conversationId: SQL) => SQL;
  },
): SQL {
  const { userId, presentIn } = who;
  const at = sql`${sessions}.parent_conversation_id`;
  const usable = agentUsable(
    db,
    sql`${sessions}.workspace_id`,
    { userId, keyAgentId: null },
    agentIdOfRelease(sql`${sessions}.agent_release_id`),
  );
  const door = sql`(CASE WHEN ${shareScope} = 'private_channel' THEN ${presentIn(at)}
      WHEN ${at} IS NULL THEN true
      ELSE EXISTS (SELECT 1 FROM ${conversations} oc WHERE oc.id = ${at} AND (
        (oc.kind = 'dm' AND oc.person_user_id = ${userId})
        OR (oc.kind = 'channel' AND (${presentIn(sql`oc.id`)}
          OR (${channelKindOf(sql`oc`)} = 'public_channel' AND ${usable})))))
      END AND ${codeChannelOpenTo(sql`${sessions}.id`, presentIn)})`;
  const share = sql`(${sql.join(
    [
      sql`${shareScope} = 'private_channel'`,
      sql`(${shareScope} = 'workspace' AND (${sessions}.workspace_id IS NULL
        OR ${openToWorkspace} OR ${inPublicChannel}
        OR ${personInsideTeamAt(db, userId, openedToTeamAt)}))`,
      sql`${sessions}.created_by_user_id = ${userId}`,
      ...sharedWithPerson(userId),
    ],
    sql` OR `,
  )})`;
  const rule = sql`(${door} AND ${share})`;
  return sql`EXISTS (SELECT 1 FROM ${sessions}
    WHERE ${sessions}.id = ${who.sessionId}
      AND (${sessions}.handed_by_agent_id IS NULL OR ${usable})
      AND ${andOfGiver(rule, rule)}
      AND NOT ${sessionCleanedUp(sql`${sessions}.id`)})`;
}
