import type { MemoryAudience } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { codeChannelOpenTo } from "./code-channel-door.ts";
import {
  channelKindOf,
  conversationSeenBy,
} from "./conversation-visibility.ts";
import { agentUsable } from "./relations.ts";
import {
  andOfGiver,
  inPublicChannel,
  sessionVisibleTo,
  shareScope,
} from "./session-shares.ts";
import { openedToThisTeam } from "./session-team.ts";

type SessionViewer = Parameters<typeof sessionVisibleTo>[1];

type ChannelAt = { slackTeamId: string; channelId: string };

type Agent = { workspaceId: string; agentId: string };

/** What of an agent's work each kind of place may be told. */
type Rules = {
  /** Shown to all who see its public channel. */
  publicly: SQL;
  /** Shown to all who see its channel, this one, public or private. */
  in(channel: ChannelAt): SQL;
  /** Shown to the agent's managing team, past what is shown publicly. */
  toTeam(teamId: string): SQL;
  /** Applied to each of the above. */
  told(rule: SQL): SQL;
  seenBy(viewer: SessionViewer): SQL;
};

const openToAll = (
  db: Database,
  { workspaceId, agentId }: { workspaceId: string; agentId: string | SQL },
) => agentUsable(db, workspaceId, { userId: null, keyAgentId: null }, agentId);

function toldTo(
  openAgent: SQL,
  audiences: readonly MemoryAudience[],
  viewers: readonly SessionViewer[],
  rules: Rules,
): SQL {
  if (audiences.length === 0) return sql`false`;
  const { publicly, told } = rules;
  const everywhere = sql`(${publicly} AND ${openAgent})`;
  const readBy = (audience: MemoryAudience): SQL => {
    switch (audience.kind) {
      case "person":
      case "assistant":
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
            : sql`${everywhere} OR (${publicly} AND ${rules.in({ slackTeamId, channelId })})`,
        );
      }
      case "channel":
        return told(sql`${everywhere} OR ${rules.in(audience)}`);
      case "managing_team":
        return told(sql`${publicly} OR ${rules.toTeam(audience.teamId)}`);
      case "members":
        return told(everywhere);
      case "shared_channel":
      case "unknown":
        return sql`false`;
    }
  };
  return sql`(${sql.join(
    [...audiences.map(readBy), ...viewers.map(rules.seenBy)],
    sql` AND `,
  )})`;
}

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
  agent: Agent,
  audiences: readonly MemoryAudience[],
  viewers: readonly SessionViewer[],
): SQL {
  const openAgent = openToAll(db, agent);
  const openGiver = openToAll(db, {
    ...agent,
    agentId: sql`sessions.handed_by_agent_id`,
  });
  return toldTo(openAgent, audiences, viewers, {
    publicly: sql`(${shareScope} = 'workspace' AND ${inPublicChannel})`,
    in: ({ slackTeamId, channelId }) =>
      sql`(${shareScope} IN ('workspace', 'private_channel') AND EXISTS (SELECT 1 FROM conversations ac WHERE ac.id = sessions.parent_conversation_id AND ac.kind = 'channel' AND ac.team_id = ${slackTeamId} AND ac.channel_id = ${channelId}))`,
    toTeam: (teamId) =>
      sql`(${shareScope} = 'workspace' AND sessions.parent_conversation_id IS NULL AND ${openedToThisTeam(teamId)})`,
    // Work another agent handed on is seen by those who may use both agents,
    // whether a session or a conversation handed it on; and work moved to a
    // private code channel by the people there.
    told: (rule) => {
      const placed = sql`((${rule}) AND ${codeChannelOpenTo(sql`sessions.id`, [])})`;
      return sql`((sessions.handed_by_agent_id IS NULL OR (${openAgent} AND ${openGiver})) AND ${andOfGiver(placed, placed)})`;
    },
    seenBy: (viewer) => sessionVisibleTo(db, viewer),
  });
}

/**
 * The same of what the agent said in `conversation`, a conversations row or
 * alias of the enclosing query, such as a task it proposed there.
 */
export function conversationToldTo(
  db: Database,
  agent: Agent,
  conversation: SQL,
  audiences: readonly MemoryAudience[],
  viewers: readonly SessionViewer[],
): SQL {
  return toldTo(openToAll(db, agent), audiences, viewers, {
    publicly: sql`(${conversation}.kind = 'channel' AND ${channelKindOf(conversation)} = 'public_channel')`,
    in: ({ slackTeamId, channelId }) =>
      sql`(${conversation}.kind = 'channel' AND ${conversation}.team_id = ${slackTeamId} AND ${conversation}.channel_id = ${channelId})`,
    toTeam: () => sql`false`,
    told: (rule) => sql`(${rule})`,
    seenBy: ({ userId, agentIds, privateChannels = [], guest }) =>
      conversationSeenBy(
        {
          userId,
          agentIds,
          presentIn: privateChannels,
          ...(guest && { guest }),
        },
        conversation,
      ),
  });
}
