import { type SQL, sql } from "drizzle-orm";

/**
 * A DM topic both made and placed before the person's live link in its team
 * was placed for the Slack account they linked before: not their DM now.
 * One made before the link and placed after it (by a mirror, which keeps
 * created_at) is theirs; its thread's ts is when Slack placed it, and the
 * talk itself, which has none, was placed when Slack last showed it. On
 * Slack's clock, so the link's time is cut to the second, as a fake ts is.
 * `topic` is an alias of a placed conversation_topics row.
 */
export const dmTopicLinkedSince = (on: {
  topic: SQL;
  workspaceId: SQL;
  personUserId: SQL;
}) => sql`EXISTS (
  SELECT 1 FROM linked_accounts ll
  WHERE ll.workspace_id = ${on.workspaceId}
    AND ll.user_id = ${on.personUserId} AND ll.provider = 'slack'
    AND ll.status = 'active'
    AND ll.external_tenant = ${on.topic}.slack_team_id
    AND floor(extract(epoch FROM ll.created_at)) <= GREATEST(
      extract(epoch FROM ${on.topic}.created_at),
      extract(epoch FROM ${on.topic}.slack_placed_at),
      ${on.topic}.slack_thread_ts::numeric))`;
