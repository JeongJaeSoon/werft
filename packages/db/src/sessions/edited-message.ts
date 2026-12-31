import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { neverGiven } from "./unstarted-request.ts";

/**
 * Keeps the edited text of a Slack message on the agent's turns made of that
 * message alone, while no engine was given them: the turn that is told of such
 * a request gives it as it is now. Null takes away an older edit's, as does an
 * edit by anyone but whoever asked: a request is told in its asker's own words.
 * Only for the latest edit there is, however late this comes.
 */
export async function keepEditedMessage(
  db: Database,
  edit: {
    workspaceId: string;
    agentId: string;
    teamId: string;
    channelId: string;
    ts: string;
    at: Date;
    /** The Slack user who edited it, where Slack said. */
    by: string | null;
    text: string | null;
  },
): Promise<void> {
  await db.execute(sql`
    UPDATE turns t SET edited_message = CASE WHEN EXISTS (
        SELECT 1 FROM linked_accounts la
        WHERE la.id::text = t.requester_auth ->> 'linked_account_id'
          AND la.external_user_id = ${edit.by}::text)
      THEN ${edit.text}::text END
    FROM conversation_inputs i
    WHERE i.workspace_id = ${edit.workspaceId}::uuid
      AND i.agent_id = ${edit.agentId}::uuid
      AND i.slack_team_id = ${edit.teamId}
      AND i.slack_channel_id = ${edit.channelId} AND i.slack_ts = ${edit.ts}
      AND t.id = i.turn_id AND (t.ended_at IS NULL OR ${neverGiven(sql.raw("t"))})
      AND jsonb_array_length(t.sources -> 'direct') = 1
      AND EXISTS (SELECT 1 FROM edited_sources e
        WHERE e.workspace_id = i.workspace_id AND e.team_id = i.slack_team_id
          AND e.channel_id = i.slack_channel_id AND e.ts = i.slack_ts
          AND e.edited_at = ${edit.at.toISOString()}::timestamptz)`);
}
