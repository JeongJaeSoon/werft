import { type SQL, sql } from "drizzle-orm";
import { notifyAfterCommit } from "../commit-notices.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { conversationTurnHoldsPlace } from "./turn-sources.ts";

/**
 * Tells the open consoles of each person whose DM is one of the conversations
 * `c` that `which` holds to read it again, once `tx` has committed. It names
 * the person and the agent, and nothing of what was said.
 */
async function tellTalks(tx: Database, which: SQL): Promise<void> {
  const talks = rowsOf<{ payload: string }>(
    await tx.execute(sql`
      SELECT 'talk:' || c.workspace_id || ':' || c.person_user_id || ':'
        || c.agent_id AS payload
      FROM conversations c WHERE c.kind = 'dm' AND ${which}`),
  );
  await notifyAfterCommit(
    tx,
    "session_events",
    ...talks.map(({ payload }) => payload),
  );
}

export const tellTalkOfTurn = (tx: Database, turnId: string) =>
  tellTalks(
    tx,
    sql`c.id = (SELECT ct.conversation_id FROM conversation_turns ct
      WHERE ct.id = ${turnId}::uuid)`,
  );

export const tellTalksOfTopics = (tx: Database, topics: SQL) =>
  tellTalks(
    tx,
    sql`c.id IN (SELECT tt.conversation_id FROM conversation_topics tt
      WHERE tt.id IN (${topics}))`,
  );

/** The DM the Slack message was in, and those with an answer that rests on it. */
export const tellTalksOfSource = (
  tx: Database,
  source: {
    workspaceId: string;
    teamId: string;
    channelId: string;
    ts: string;
  },
) =>
  tellTalks(
    tx,
    sql`c.workspace_id = ${source.workspaceId}::uuid AND c.id IN (
      SELECT tp.conversation_id FROM conversation_topics tp
      WHERE tp.workspace_id = ${source.workspaceId}::uuid
        AND tp.slack_team_id = ${source.teamId}
        AND tp.slack_channel_id = ${source.channelId}
      UNION ALL
      SELECT ct.conversation_id FROM conversation_turns ct
      WHERE ct.workspace_id = ${source.workspaceId}::uuid
        AND ct.sources IS NOT NULL AND ${conversationTurnHoldsPlace(source)})`,
  );
