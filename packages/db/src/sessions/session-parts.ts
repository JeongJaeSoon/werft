import { IN_FLIGHT_STATUSES } from "@werft-ai/platform";
import { inArray, type SQL, sql } from "drizzle-orm";
import { partOf, periodAt } from "../access-control/index.ts";
import {
  agentReleases,
  agentTeamPeriods,
  providerUsage,
  sessions,
  turns,
} from "../schema.ts";

// A session cut where its agent changed teams: what it spent is of the team
// that managed the agent then, the session itself of the team it was made in.

const at = (column: string) => sql.raw(`"sessions"."part_${column}"`);

/** What a row of `sessionParts`, read as `sessions`, has beside its session. */
export const sessionPart = {
  teamId: at("team_id"),
  /** When that team's time began; null of an agent with none. */
  teamSince: at("team_since"),
  /** The part the session was made in: one a session, there to count it by. */
  made: at("made"),
  /** Made in it, or a model was called in it. */
  used: at("used"),
  since: at("since"),
  until: at("until"),
  costUsd: at("cost_usd"),
  providerTokens: at("provider_tokens"),
};

const columns = (of: Record<keyof typeof sessionPart, SQL>) => sql`
  ${of.teamId} AS part_team_id, ${of.teamSince} AS part_team_since,
  ${of.made} AS part_made, ${of.used} AS part_used,
  ${of.since} AS part_since, ${of.until} AS part_until,
  ${of.costUsd} AS part_cost_usd, ${of.providerTokens} AS part_provider_tokens`;

const START = sql`'-infinity'::timestamptz`;
const END = sql`'infinity'::timestamptz`;

/** The sessions `where` keeps, uncut: each one part, of no team told. */
export const wholeSessions = (where: SQL): SQL => sql`(
  SELECT ${sessions}.*, ${columns({
    teamId: sql`NULL::uuid`,
    teamSince: sql`NULL::timestamptz`,
    made: sql`true`,
    used: sql`true`,
    since: START,
    until: END,
    costUsd: sql`${sessions.costUsd}`,
    providerTokens: sql`${sessions.providerTokens}`,
  })}
  FROM ${sessions} WHERE ${where}) AS ${sessions}`;

// A turn from its start to its end, an open one to the read. One that never
// started is of when it was called off, or of now while it waits.
const open = inArray(turns.status, IN_FLIGHT_STATUSES);
const began = sql`coalesce(${turns.startedAt}, CASE WHEN ${open} THEN now() ELSE ${turns.endedAt} END, ${turns.createdAt})`;
const ended = sql`CASE WHEN ${open} THEN now() ELSE coalesce(${turns.endedAt}, ${turns.startedAt}, ${turns.createdAt}) END`;

/** Whether some of the turn the enclosing query reads fell in that time. */
export const turnWithin = (since: SQL, until: SQL): SQL =>
  sql`(${began} < ${until} AND (${ended} > ${since} OR ${began} >= ${since}))`;

/**
 * The time `at`, as no index has it. By an index, a join to the periods reads
 * all of a period's rows again for each agent that ever changed teams.
 */
export const unindexed = (at: SQL): SQL => sql`(${at} + interval '0')`;

/**
 * The sessions `where` keeps, a row for each time of a managing team of their
 * agent from the one they were made in on: `sessionPart.used` tells those with
 * nothing in them. Most agents never change teams, and their sessions are not
 * looked into.
 */
export function sessionParts(where: SQL): SQL {
  const from = (madeAt: SQL) => sql`FROM ${sessions}
    LEFT JOIN ${agentReleases} mr ON mr.id = ${sessions.agentReleaseId}
    LEFT JOIN ${agentTeamPeriods} tp ON ${periodAt(sql`mr.agent_id`, madeAt)}`;
  const first = sql`(lp.started_at = tp.started_at)`;
  return sql`(
  SELECT ${sessions}.*, ${columns({
    teamId: sql`tp.team_id`,
    teamSince: sql`tp.started_at`,
    made: sql`true`,
    used: sql`true`,
    since: START,
    until: END,
    costUsd: sql`${sessions.costUsd}`,
    providerTokens: sql`${sessions.providerTokens}`,
  })}
  ${from(sql`${sessions.createdAt}`)}
  WHERE ${where} AND (tp.ended_at IS NULL OR tp.ended_at = 'infinity')
  UNION ALL
  SELECT ${sessions}.*, part.*
  ${from(unindexed(sql`${sessions.createdAt}`))}
  CROSS JOIN LATERAL (
    SELECT ${columns({
      teamId: sql`lp.team_id`,
      teamSince: sql`lp.started_at`,
      made: first,
      used: sql`(${first} OR count(${providerUsage.exchangeId}) > 0)`,
      since: sql`CASE WHEN ${first} THEN ${START} ELSE lp.started_at END`,
      until: sql`lp.ended_at`,
      costUsd: partOf(
        sql`${sessions.costUsd}`,
        sql`sum(${providerUsage.costUsd})`,
        first,
      ),
      providerTokens: partOf(
        sql`${sessions.providerTokens}`,
        sql`sum(${providerUsage.inputTokens} + ${providerUsage.outputTokens}
          + ${providerUsage.cacheCreationInputTokens} + ${providerUsage.cacheReadInputTokens})`,
        first,
      ),
    })}
    FROM ${agentTeamPeriods} lp
    LEFT JOIN ${providerUsage} ON ${providerUsage.sessionId} = ${sessions.id}
      AND ${providerUsage.recordedAt} >= lp.started_at
      AND ${providerUsage.recordedAt} < lp.ended_at
    WHERE lp.agent_id = tp.agent_id AND lp.started_at >= tp.started_at
    GROUP BY lp.team_id, lp.started_at, lp.ended_at
  ) part
  WHERE ${where} AND tp.ended_at < 'infinity') AS ${sessions}`;
}
