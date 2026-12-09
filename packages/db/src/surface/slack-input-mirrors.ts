import { type SQL, sql } from "drizzle-orm";
import { dmModeOf } from "../agents/index.ts";

/** The scope `conversations.open` needs to open a person's DM with the app. */
export const SLACK_DM_OPEN_SCOPE = "im:write";

/**
 * Joins the agent's own Slack app as `a` and its install in the team
 * `on.teamId` names, not revoked, as `inst`: the only way Slack can carry
 * anything of the agent's there.
 */
export function agentAppInstallJoin(on: {
  workspaceId: SQL;
  agentId: SQL;
  teamId: SQL;
}): SQL {
  return sql`JOIN slack_apps a ON a.workspace_id = ${on.workspaceId}
          AND a.agent_id = ${on.agentId} AND a.kind = 'agent' AND a.state = 'created'
        JOIN slack_installations inst ON inst.app_id = a.app_id
          AND inst.team_id = ${on.teamId} AND inst.status <> 'revoked'`;
}

/**
 * Whether the app `agentAppInstallJoin` joined as `a` holds the grant to
 * open a DM: an admin approved it, which a scope the manifest asks for is not.
 */
export const agentAppDmOpenGranted = sql`COALESCE(${SLACK_DM_OPEN_SCOPE} = ANY (a.bot_scopes), false)`;

/** Whether the agent's app is installed, not revoked, in one of `teams`. */
export function agentInstalledIn(on: {
  workspaceId: SQL;
  agentId: SQL;
  teams: SQL;
}): SQL {
  return sql`EXISTS (
    SELECT 1 FROM slack_apps ia
    JOIN slack_installations ii ON ii.app_id = ia.app_id
    WHERE ia.workspace_id = ${on.workspaceId} AND ia.agent_id = ${on.agentId}
      AND ia.kind = 'agent' AND ia.state = 'created'
      AND ii.status <> 'revoked' AND ii.team_id IN (${on.teams}))`;
}

/**
 * A DM topic both made and placed before the person's live link in its team
 * was placed for the Slack account they linked before: not their DM now.
 * One made before the link and placed after it (by a mirror, which keeps
 * created_at) is theirs; its thread's ts is when Slack placed it. On Slack's
 * clock, so the link's time is cut to the second, as a fake ts is.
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
      ${on.topic}.slack_thread_ts::numeric))`;

/**
 * Whether the agent's one-to-one conversations are turned off: then nothing
 * of a web DM goes to Slack, the person's messages nor the agent's answers,
 * and what was kept back is not sent once they are on again. Every path that
 * mirrors the web into a Slack DM asks this one place.
 */
export const slackDmTurnedOff = (agentId: SQL) =>
  sql`(${dmModeOf(agentId)} = 'off')`;
