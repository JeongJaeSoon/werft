import type { Agent } from "@werft-ai/contracts";
import type { StoredAgent } from "@werft-ai/platform";
import { and, eq, type SQLWrapper, sql } from "drizzle-orm";
import { agentUsable, insideAgent } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { agentAdminTeams, agents, memberTeams } from "../schema.ts";
import { readReason } from "../schema-shared.ts";
import { characterOf } from "./agent-character.ts";
import type { AgentRow } from "./live-columns.ts";

/** The managing team's name beside an agents row; a deleted team keeps its name. */
export const managingTeamName = sql<string>`(select ${memberTeams.name} from ${memberTeams} where ${memberTeams.id} = ${agents.managingTeamId} and ${memberTeams.workspaceId} = ${agents.workspaceId})`;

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

/**
 * The names of the teams whose people are inside the agent `agentId`: the one
 * that manages it, `managingTeam`, then those added to it.
 */
export const insideTeamNames = (
  agentId: SQLWrapper,
  managingTeam: SQLWrapper,
) => sql<string[]>`(
  SELECT coalesce(jsonb_agg(nt.name ORDER BY nt.id <> ${managingTeam}, nt.name), '[]') FROM ${memberTeams} nt
  WHERE nt.archived_at IS NULL AND (nt.id = ${managingTeam}
    OR nt.id IN (SELECT na.team_id FROM ${agentAdminTeams} na WHERE na.agent_id = ${agentId})))`;
/**
 * `insideTeamNames` beside an agents row. Wrapped: a column at the top of a
 * selected expression loses its table's name, and `id` here is another's.
 */
export const audienceTeams = sql<
  string[]
>`(${insideTeamNames(agents.id, agents.managingTeamId)})`;

/** The name of who emergency-stopped the agent, beside an agents row. */
export const emergencyStopperName = sql<string | null>`(
  SELECT u.display_name FROM users u
  WHERE u.id = ${agents.emergencyStoppedBy})`;

/** The settings saved but not applied, and why, or null when there are none. */
export const draftOf = (row: AgentRow) =>
  row.draftVersionId === null || row.draftConnectionId === null
    ? null
    : {
        version_id: row.draftVersionId,
        connection_id: row.draftConnectionId,
        failure: row.draftFailure && readReason(row.draftFailure),
      };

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
  managingTeamName: string,
  ownerless: boolean,
  audienceTeams: string[],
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
    ...(row.kind === "assistant"
      ? { managing_team_id: null, managing_team_name: null }
      : {
          managing_team_id: row.managingTeamId,
          managing_team_name: managingTeamName,
        }),
    audience_limited: true,
    audience_teams: audienceTeams,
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
    packages_enabled: row.packagesEnabled,
    security_level: row.securityLevel as Agent["security_level"],
    docker_policy: row.dockerPolicy as Agent["docker_policy"],
    agent_account_public_channels: row.agentAccountPublicChannels,
    dm_enabled: row.dmEnabled,
    without_manager: ownerless,
    without_manager_since: row.ownerlessSince?.toISOString() ?? null,
    created_by: row.createdBy,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}
