import type { Agent } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import { agents, memberTeams } from "../schema.ts";
import { characterOf } from "./agent-character.ts";

type AgentRow = typeof agents.$inferSelect;

/** The managing team's name beside an agents row; a deleted team keeps its name. */
export const managingTeamName = sql<string>`(select ${memberTeams.name} from ${memberTeams} where ${memberTeams.id} = ${agents.managingTeamId} and ${memberTeams.workspaceId} = ${agents.workspaceId})`;
/** Beside an agents row: its managing team is not the holding team. */
export const audienceLimited = sql<boolean>`exists (select 1 from ${memberTeams} where ${memberTeams.id} = ${agents.managingTeamId} and ${memberTeams.workspaceId} = ${agents.workspaceId} and not ${memberTeams.holdsUnassigned})`;

/** The name of who emergency-stopped the agent, beside an agents row. */
export const emergencyStopperName = sql<string | null>`(
  SELECT u.display_name FROM users u
  WHERE u.id = ${agents.emergencyStoppedBy})`;

export function agentOf(
  row: AgentRow,
  managingTeamName: string,
  ownerless: boolean,
  audienceLimited: boolean,
  stopperName: string | null,
  awaiting: NonNullable<Agent["awaiting_budget"]> | null,
): Agent {
  return {
    id: row.id,
    workspace_id: row.workspaceId,
    slug: row.slug,
    name: row.name,
    description: row.description,
    character: characterOf(row),
    managing_team_id: row.managingTeamId,
    managing_team_name: managingTeamName,
    audience_limited: audienceLimited,
    status: row.status as Agent["status"],
    emergency_stop:
      row.emergencyStoppedAt === null || row.emergencyStopReason === null
        ? null
        : {
            stopped_at: row.emergencyStoppedAt.toISOString(),
            stopped_by:
              row.emergencyStoppedBy === null || stopperName === null
                ? null
                : { user_id: row.emergencyStoppedBy, name: stopperName },
            reason: row.emergencyStopReason,
          },
    awaiting_budget: awaiting,
    active_settings_id: row.activeReleaseId,
    activation_revision: row.activationRevision,
    auto_model_migration: false,
    packages_enabled: row.packagesEnabled,
    security_level: row.securityLevel as Agent["security_level"],
    docker_policy: row.dockerPolicy as Agent["docker_policy"],
    agent_account_public_channels: row.agentAccountPublicChannels,
    dm_enabled: row.dmEnabled,
    model_migration_failure: null,
    without_manager: ownerless,
    without_manager_since: row.ownerlessSince?.toISOString() ?? null,
    created_by: row.createdBy,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}
