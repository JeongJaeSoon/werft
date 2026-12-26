import type { M1Place } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { madeBy } from "../deletion-records.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

export async function deleteInstallEngagements(
  tx: Database,
  install: { workspace_id: string; team_id: string },
  agents: SQL,
  upTo?: string,
) {
  return rowsOf(
    await tx.execute(sql`
      DELETE FROM conversation_engagements
      WHERE workspace_id = ${install.workspace_id}::uuid AND team_id = ${install.team_id}
        AND agent_id IN ${agents} ${madeBy("created_at", upTo)}
      RETURNING ts`),
  ).length;
}

export async function deleteChannelEngagements(
  tx: Database,
  place: M1Place,
  upTo: string,
) {
  return rowsOf<{ ts: string }>(
    await tx.execute(sql`
      DELETE FROM conversation_engagements
      WHERE (workspace_id, team_id, channel_id) =
        (${place.workspaceId}::uuid, ${place.teamId}, ${place.channelId})
        AND agent_id = ${place.agentId}::uuid
        ${madeBy("created_at", upTo)}
      RETURNING ts`),
  ).map((row) => row.ts);
}

/**
 * The post a person's turn `t` was asked in, by its ts: of an answer to a
 * question back, the one its request was first made in.
 */
export const turnAskedTs = (t: SQL) =>
  sql`COALESCE(${t}.slack_subject ->> 'firstAskedTs',
    (SELECT min(e.ts) FROM conversation_engagements e
    WHERE e.conversation_turn_id = ${t}.id AND e.kind = 'mention'))`;

/** Whether the agent took the Slack post into a session or a turn already. */
export async function postEngaged(
  db: Database,
  post: { agentId: string; teamId: string; channelId: string; ts: string },
): Promise<boolean> {
  const rows = rowsOf(
    await db.execute(sql`
      SELECT 1 FROM conversation_engagements e
      WHERE e.agent_id = ${post.agentId}::uuid
        AND e.team_id = ${post.teamId}
        AND e.channel_id = ${post.channelId}
        AND e.ts = ${post.ts}`),
  );
  return rows.length > 0;
}
