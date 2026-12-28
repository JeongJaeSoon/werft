import type { Agent } from "@werft-ai/contracts";
import type { StoredAgent } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import { agentUsable, insideAgent } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { agents, memberTeams } from "../schema.ts";
import { characterOf } from "./agent-character.ts";

type AgentRow = typeof agents.$inferSelect;

/** The managing team's name beside an agents row, null for the assistant; a deleted team keeps its name. */
export const managingTeamName = sql<
  string | null
>`(select ${memberTeams.name} from ${memberTeams} where ${memberTeams.id} = ${agents.managingTeamId} and ${memberTeams.workspaceId} = ${agents.workspaceId})`;
/** Beside an agents row: its managing team is not the holding team, or it is the assistant. */
export const audienceLimited = sql<boolean>`(${agents.kind} = 'assistant' or exists (select 1 from ${memberTeams} where ${memberTeams.id} = ${agents.managingTeamId} and ${memberTeams.workspaceId} = ${agents.workspaceId} and not ${memberTeams.holdsUnassigned}))`;

/** Beside an agents row: not the assistant, which no list of agents names. */
export const notAssistant = eq(agents.kind, "agent");

/**
 * Only the agents the reader is inside are in their list or counts, and of
 * those not a private one they may not use: the same predicate the start
 * decision and /v1/usable-agents read.
 */
export function visibleTo(db: Database, workspaceId: string, userId: string) {
  return and(
    notAssistant,
    insideAgent(db, workspaceId, userId, agents.id),
    agentUsable(db, workspaceId, { userId, keyAgentId: null }, agents.id),
  );
}

/** The name of who emergency-stopped the agent, beside an agents row. */
export const emergencyStopperName = sql<string | null>`(
  SELECT u.display_name FROM users u
  WHERE u.id = ${agents.emergencyStoppedBy})`;

/** `storedAgentOf` where the row cannot be the assistant's. */
export function agentOf(...row: Parameters<typeof storedAgentOf>): Agent {
  const { managing_team_id, managing_team_name, ...agent } = storedAgentOf(
    ...row,
  );
  if (managing_team_id === null || managing_team_name === null) {
    throw new Error(`agent ${agent.id} is the assistant`);
  }
  return { ...agent, managing_team_id, managing_team_name };
}

export function storedAgentOf(
  row: AgentRow,
  managingTeamName: string | null,
  ownerless: boolean,
  audienceLimited: boolean,
  stopperName: string | null,
  awaiting: NonNullable<Agent["awaiting_budget"]> | null,
): StoredAgent {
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
    ownerless,
    ownerless_since: row.ownerlessSince?.toISOString() ?? null,
    created_by: row.createdBy,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}
