import { randomUUID } from "node:crypto";
import {
  type BindingListen,
  DEFAULT_SURFACE_CEILING,
} from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import {
  installStillLive,
  liveIdentityOfInstall,
} from "../access-control/index.ts";
import { dmModeOf } from "../agents/index.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { surfaceBindings } from "../schema.ts";

/** The line a DM thread of turns ended by the turning off is told. */
export const DM_TURNED_OFF_NOTICE_KEY_PREFIX = "dm_turned_off_notice:";

/**
 * A binding's mode as every read sees it: a Slack DM row's is its agent's
 * one-to-one setting, whatever the row holds.
 */
export const bindingModeRead = () =>
  sql<"off" | "on">`CASE
    WHEN ${surfaceBindings.surfaceKind} = 'dm'
      THEN ${dmModeOf(sql`${surfaceBindings.agentId}`)}
    ELSE ${surfaceBindings.mode} END`;

/**
 * What a Slack channel binding hears, as SQL over the binding's alias: its
 * own listen setting, except that an agent that does not speak first hears
 * mentions alone where the channel would hear every message. The platform's
 * `effectiveListen` says the same; a test holds the two to one table.
 */
export function heardListen(binding: string): SQL<BindingListen> {
  const b = sql.raw(binding);
  return sql<BindingListen>`(CASE WHEN ${b}.listen = 'free' AND NOT EXISTS (
    SELECT 1 FROM agents heard_agent
    WHERE heard_agent.id = ${b}.agent_id AND heard_agent.proactive_enabled
  ) THEN 'mention' ELSE ${b}.listen END)`;
}

/**
 * Writes the install's DM row on its first DM when there is none live, its
 * mode its agent's one-to-one setting.
 */
export async function insertDmBindingRow(
  db: Database,
  installationId: string,
): Promise<void> {
  const identity = await liveIdentityOfInstall(db, installationId);
  if (identity === null) return;
  const { actions, disclosure } = DEFAULT_SURFACE_CEILING;
  // Written only while the identity is still live, as read in the write.
  await db.execute(sql`
    INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
      installation_id, surface_kind, mode, ceiling_actions,
      ceiling_disclosure)
    SELECT ${randomUUID()}, ${identity.workspaceId}::uuid,
      ${identity.agentId}::uuid, 'slack', ${installationId}::uuid, 'dm',
      ${dmModeOf(sql`${identity.agentId}::uuid`)},
      ARRAY[${sql.join(
        actions.map((action) => sql`${action}`),
        sql`, `,
      )}]::text[], ${disclosure}
    WHERE ${installStillLive(installationId)}
    ON CONFLICT DO NOTHING`);
}

/** Each live DM row of the agent takes the mode of its one-to-one setting. */
export async function syncDmRowModes(
  tx: Database,
  agentId: string,
  enabled: boolean,
): Promise<void> {
  const mode = enabled ? "on" : "off";
  await tx.execute(sql`
    UPDATE surface_bindings
    SET mode = ${mode}, revision = revision + 1, updated_at = ${DB_NOW}
    WHERE agent_id = ${agentId}::uuid AND surface_kind = 'dm'
      AND revoked_at IS NULL AND mode <> ${mode}`);
}

/**
 * Tells each thread of DM turns the turning off ended, once; the number of
 * threads it could not tell.
 */
export async function tellDmTurnedOff(
  tx: Database,
  turnIds: readonly string[],
): Promise<number> {
  if (turnIds.length === 0) return 0;
  // Loaded when used: the outbox it writes through reads the sessions
  // domain as it loads, and this entrance is on that domain's own load path.
  const { tellCancelledThreads } = await import("./conversation-rollout.ts");
  return tellCancelledThreads(tx, turnIds, {
    line: "dmOff",
    keyPrefix: DM_TURNED_OFF_NOTICE_KEY_PREFIX,
  });
}
