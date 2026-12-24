import { randomUUID } from "node:crypto";
import type { ConversationInputId } from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import { dmModeOf } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

export async function requeueInputMirror(
  tx: Database,
  inputId: ConversationInputId,
): Promise<boolean> {
  const live = rowsOf(
    await tx.execute(sql`
      SELECT 1 FROM slack_outbox
      WHERE input_id = ${inputId}::uuid
        AND status IN ('pending', 'sending')`),
  );
  if (live.length > 0) return false;
  // The same post as the last one, under a new correlation id. With no
  // mirror row yet the outbox enqueues the input's first once pending.
  const correlationId = randomUUID();
  await tx.execute(sql`
    INSERT INTO slack_outbox (
      id, workspace_id, agent_id, slack_app_id, installation_id, kind,
      channel_id, thread_ts, body, dedupe_key, sources, input_id,
      correlation_id
    )
    SELECT ${randomUUID()}::uuid, so.workspace_id, so.agent_id,
      so.slack_app_id, so.installation_id, so.kind, so.channel_id,
      so.thread_ts, so.body,
      'input_mirror:' || so.input_id::text || ':' || ${correlationId},
      so.sources, so.input_id, ${correlationId}::uuid
    FROM slack_outbox so
    WHERE so.input_id = ${inputId}::uuid
    ORDER BY so.seq DESC LIMIT 1`);
  return true;
}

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
 * Whether the agent's one-to-one conversations are turned off: then nothing
 * of a web DM goes to Slack, the person's messages nor the agent's answers,
 * and what was kept back is not sent once they are on again. Every path that
 * mirrors the web into a Slack DM asks this one place.
 */
export const slackDmTurnedOff = (agentId: SQL) =>
  sql`(${dmModeOf(agentId)} = 'off')`;
