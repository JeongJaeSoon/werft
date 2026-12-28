import type { MemoryAudience, SessionViewer } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { conversations, sessions } from "../schema.ts";
import { agentUsable } from "./administers.ts";
import { codeChannelOpenTo } from "./code-channel-door.ts";
import {
  andOfGiver,
  inPublicChannel,
  sessionVisibleTo,
  shareScope,
} from "./session-shares.ts";
import { openedToPresentTeam } from "./session-team.ts";

type ChannelAt = { slackTeamId: string; channelId: string };

/** The session was asked for in this channel, whichever agent was asked. */
const askedIn = ({ slackTeamId, channelId }: ChannelAt): SQL =>
  sql`EXISTS (SELECT 1 FROM ${conversations} ac WHERE ac.id = ${sessions}.parent_conversation_id AND ac.kind = 'channel' AND ac.team_id = ${slackTeamId} AND ac.channel_id = ${channelId})`;

/**
 * Whether everyone who reads what the agent says in all of `audiences` may
 * see the session the enclosing query reads from `sessions`, and so may each
 * of `viewers`: whoever asked, and whoever else is known by name. The one rule
 * of what an agent tells of its other work where several people read, asked
 * before anything is looked for, listed or counted.
 *
 * A public channel's work is told anywhere in the company while everyone may
 * use the agent, and in its own channel alone while only some may. A session
 * shown to fewer than its channel is told only to a person alone. With an
 * audience someone from outside is in, or one not known, nothing is told; nor
 * is it with no audience at all, or to a person who is not among `viewers`.
 */
export function sessionToldTo(
  db: Database,
  agent: { workspaceId: string; agentId: string },
  audiences: readonly MemoryAudience[],
  viewers: readonly SessionViewer[],
): SQL {
  if (audiences.length === 0) return sql`false`;
  const openAgent = agentUsable(
    db,
    agent.workspaceId,
    { userId: null, keyAgentId: null },
    agent.agentId,
  );
  const leftToAll = sql`${shareScope} = 'workspace'`;
  const publicly = sql`(${leftToAll} AND ${inPublicChannel})`;
  // Work another agent handed on is its receiver's users' alone to see, and
  // work moved to a private code channel the people's there.
  const told = (rule: SQL): SQL => {
    const placed = sql`((${rule}) AND ${codeChannelOpenTo(sql`${sessions}.id`, [])})`;
    return sql`((${sessions}.handed_by_agent_id IS NULL OR ${openAgent}) AND ${andOfGiver(placed, placed)})`;
  };
  const everywhere = sql`(${publicly} AND ${openAgent})`;
  const readBy = (audience: MemoryAudience): SQL => {
    switch (audience.kind) {
      case "person":
        // Seen as one of `viewers`, by all their own doors.
        return viewers.some(
          ({ userId }) =>
            userId?.toLowerCase() === audience.userId.toLowerCase(),
        )
          ? sql`true`
          : sql`false`;
      case "workspace": {
        const { slackTeamId, channelId } = audience;
        return told(
          slackTeamId === undefined || channelId === undefined
            ? everywhere
            : sql`${everywhere} OR (${publicly} AND ${askedIn({ slackTeamId, channelId })})`,
        );
      }
      case "channel":
        return told(
          sql`${everywhere} OR (${shareScope} IN ('workspace', 'private_channel') AND ${askedIn(audience)})`,
        );
      case "managing_team":
        return told(
          sql`${publicly} OR (${leftToAll} AND ${sessions}.parent_conversation_id IS NULL AND ${openedToPresentTeam(audience.teamId)})`,
        );
      case "members":
        return told(everywhere);
      case "shared_channel":
      case "unknown":
        return sql`false`;
    }
  };
  return sql`(${sql.join(
    [
      ...audiences.map(readBy),
      ...viewers.map((viewer) => sessionVisibleTo(db, viewer)),
    ],
    sql` AND `,
  )})`;
}
