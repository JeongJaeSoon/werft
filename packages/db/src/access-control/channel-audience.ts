import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agentReleases } from "../schema.ts";
import { codeChannelOpenTo } from "./code-channel-door.ts";
import { channelKindOf } from "./conversation-visibility.ts";
import { agentUsable } from "./relations.ts";
import { andOfGiver, inPublicChannel, shareScope } from "./session-shares.ts";
import { openToWorkspace } from "./session-team.ts";

/**
 * Whether everyone in a channel may open the session the enclosing query reads
 * from `sessions`, for what the agent tells them there of it. `place` is a row
 * with the workspace_id, installation_id and channel_id of whoever tells it.
 * The session's agent has to be one anyone may use, the teller's own no less.
 * The channel's own sessions are then its members'; any other has to be open
 * to the whole workspace. A channel whose kind is not known opens nothing.
 * `ownOfAnyAgent`: the channel's own sessions are told there whoever may use
 * their agent, as their answers are up there already.
 */
export function openToChannel(
  db: Database,
  place: SQL,
  { ownOfAnyAgent = false }: { ownOfAnyAgent?: boolean } = {},
): SQL {
  const anyone = { userId: null, keyAgentId: null };
  const usable = sql`(sessions.agent_release_id IS NULL OR EXISTS (
    SELECT 1 FROM ${agentReleases} car WHERE car.id = sessions.agent_release_id
      AND ${agentUsable(db, sql`${place}.workspace_id`, anyone, sql`car.agent_id`)}))`;
  const ofTheChannel = sql`EXISTS (
    SELECT 1 FROM conversations coc
    JOIN slack_installations coi ON coi.id = ${place}.installation_id
      AND coi.team_id = coc.team_id
    WHERE coc.id = sessions.parent_conversation_id AND coc.kind = 'channel'
      AND coc.channel_id = ${place}.channel_id
      AND ${channelKindOf(sql`coc`)} IS NOT NULL)`;
  const own = ownOfAnyAgent ? ofTheChannel : sql`${usable} AND ${ofTheChannel}`;
  const rule = sql`(${codeChannelOpenTo(sql`sessions.id`, [])}
    AND ((${shareScope} IN ('workspace', 'private_channel') AND ${own})
      OR (${shareScope} = 'workspace' AND ${usable} AND CASE
        WHEN sessions.parent_conversation_id IS NULL THEN ${openToWorkspace}
        ELSE ${inPublicChannel} END)))`;
  return andOfGiver(rule, rule);
}
