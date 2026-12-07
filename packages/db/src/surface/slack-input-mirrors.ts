import { type SQL, sql } from "drizzle-orm";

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
