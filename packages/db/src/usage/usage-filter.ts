import {
  HIDDEN_AGENT_ID,
  type UsageNarrow,
  type UsageSummaryFilter,
  type UsageTotalsFilter,
} from "@werft-ai/platform";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { periodAt } from "../access-control/index.ts";
import {
  agentReleases,
  agents,
  agentTeamPeriods,
  conversationCalls,
  sessions,
} from "../schema.ts";

export function periodBounds(period: { since: Date; until?: Date }) {
  const since = sql`${period.since.toISOString()}::timestamptz`;
  // The API's clock passed since; the database's may be a moment behind,
  // and a period must not end before it starts.
  const until = period.until
    ? sql`${period.until.toISOString()}::timestamptz`
    : sql`greatest(now(), ${since})`;
  return { since, until };
}

/** Joins as `tp` the period of the team that managed the agent at `at`. */
export const teamThen = (agentId: SQL, at: SQL): SQL =>
  sql`LEFT JOIN ${agentTeamPeriods} tp ON ${periodAt(agentId, at)}`;

// A team is not asked for here: `usageParts` reads what was spent in its time.
function sessionNarrowed(narrow: UsageNarrow | undefined): SQL | undefined {
  if (narrow === undefined) return undefined;
  return and(
    eq(sessions.ownerId, narrow.ownerId),
    sql`EXISTS (SELECT 1 FROM ${agentReleases}
      JOIN ${agents} ON ${agents.id} = ${agentReleases.agentId}
      WHERE ${agentReleases.id} = ${sessions.agentReleaseId}
        AND ${and(
          eq(agents.workspaceId, narrow.ownerId),
          narrow.agentId === undefined
            ? undefined
            : eq(agents.id, narrow.agentId),
        )})`,
  );
}

/**
 * The conversation calls of the owner, kept to the agents the narrowing
 * names; without an agent or a team, every call of the owner. A team's are
 * those of the agents it managed when they were made.
 */
export function callNarrowed(narrow: UsageNarrow): SQL {
  const owned = sql`${conversationCalls.workspaceId} = ${narrow.ownerId}`;
  if (narrow.agentId === undefined && narrow.teamId === undefined) return owned;
  return sql`(${owned} AND EXISTS (SELECT 1 FROM ${agents}
    WHERE ${agents.id} = ${conversationCalls.agentId}
      AND ${and(
        eq(agents.workspaceId, narrow.ownerId),
        narrow.agentId === undefined
          ? undefined
          : eq(agents.id, narrow.agentId),
        narrow.teamId === undefined
          ? undefined
          : sql`EXISTS (SELECT 1 FROM ${agentTeamPeriods} tp WHERE ${periodAt(sql`${agents.id}`, sql`${conversationCalls}.created_at`)} AND tp.team_id = ${narrow.teamId})`,
      )}))`;
}

/**
 * `agentId` as what `filter`'s reader groups by: every agent hidden from them
 * is one. The ids are literals, as read from `agents.id`: Postgres takes a
 * select list and its GROUP BY for the same key only with no parameter in it.
 */
export function agentKey(filter: UsageTotalsFilter, agentId: SQL): SQL {
  const hidden = (filter.kind === "user" && filter.hiddenAgentIds) || [];
  if (hidden.length === 0) return agentId;
  const ids = sql.raw(hidden.map((id) => `'${id}'`).join(", "));
  return sql`CASE WHEN ${agentId} IN (${ids}) THEN ${sql.raw(`'${HIDDEN_AGENT_ID}'`)}::uuid ELSE ${agentId} END`;
}

/**
 * The sessions a usage read counts, whichever team it asks about (that is for
 * `usageParts`); undefined is every session.
 */
export function startedBy(filter: UsageTotalsFilter): SQL | undefined {
  const narrowed = sessionNarrowed(filter.narrow);
  switch (filter.kind) {
    case "installation":
      return narrowed;
    case "user":
      return and(
        eq(sessions.ownerId, filter.ownerId),
        eq(sessions.createdByUserId, filter.userId),
        narrowed,
      );
    case "agent":
      return and(
        eq(sessions.ownerId, filter.ownerId),
        sql`EXISTS (SELECT 1 FROM ${agentReleases} WHERE ${agentReleases.id} = ${sessions.agentReleaseId} AND ${agentReleases.agentId} = ${filter.agentId})`,
        narrowed,
      );
  }
}

// The conversation calls a read counts beside its sessions: by the person
// they were asked for.
export function talkedBy(filter: UsageSummaryFilter): SQL {
  const narrowed =
    filter.narrow === undefined ? sql`TRUE` : callNarrowed(filter.narrow);
  switch (filter.kind) {
    case "installation":
      return narrowed;
    case "user":
      return sql`${conversationCalls.workspaceId} = ${filter.ownerId} AND ${conversationCalls.requesterUserId} = ${filter.userId} AND ${narrowed}`;
  }
}
