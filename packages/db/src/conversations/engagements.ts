import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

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
