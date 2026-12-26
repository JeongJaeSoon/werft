import type { UsageTotalsFilter } from "@werft-ai/platform";
import { type AnyColumn, eq, type SQL, sql } from "drizzle-orm";
import { partOf, periodAt, withinSpans } from "../access-control/index.ts";
import {
  agentTeamPeriods,
  providerUsage,
  sessionModelUsage,
  sessions,
} from "../schema.ts";
import {
  sessionPart,
  sessionParts,
  turnWithin,
  unindexed,
  wholeSessions,
} from "../sessions/index.ts";
import { callsCacheHourWrites } from "./cache-hour-writes.ts";
import { runSeconds, runSecondsWithin } from "./session-figures.ts";
import { startedBy } from "./usage-filter.ts";

/** What a usage read counts of the sessions created in its period. */
export type UsageParts = {
  /** Read as `sessions`, with the columns of `sessionPart`. */
  sessions: SQL;
  /** Its rows of session_model_usage, read as that. */
  pairs: SQL;
  /** Which rows of a table with no time of its own are of a session counted. */
  madeOf: (createdAt: AnyColumn, sessionId: AnyColumn) => SQL;
  /** Whether a provider_usage row is of the row of `sessions` beside it. */
  call: SQL;
  /** Whether a turn is of the part `of`, and its run time there. */
  turn: (of: string) => SQL;
  seconds: (of: string) => SQL;
  /** Whether a session may have more than one row. */
  cut: boolean;
};

/**
 * The sessions of `filter` created in the period. What asks about a team, by
 * its filter or its key (`byTeam`), reads of each session what was spent while
 * that team managed the agent.
 */
export function usageParts(
  filter: UsageTotalsFilter,
  { since, until }: { since: SQL; until: SQL },
  byTeam = false,
): UsageParts {
  const teamId = filter.narrow?.teamId;
  const agent = filter.kind === "agent" ? filter : undefined;
  const cut = byTeam || teamId !== undefined || agent?.spans !== undefined;
  const started = startedBy(filter);
  const inPeriod = (createdAt: AnyColumn) =>
    sql`${createdAt} >= ${since} AND ${createdAt} < ${until}`;
  const where = sql`${inPeriod(sessions.createdAt)} AND ${started ?? sql`TRUE`}`;
  const ofSession = (sessionId: AnyColumn) =>
    started === undefined
      ? sql`TRUE`
      : sql`${sessionId} IN (SELECT ${sessions.id} FROM ${sessions} WHERE ${where})`;
  const ofPairs = sql`${inPeriod(sessionModelUsage.sessionCreatedAt)}
    AND ${ofSession(sessionModelUsage.sessionId)}`;
  if (!cut) {
    return {
      cut,
      sessions: wholeSessions(where),
      pairs: sql`(SELECT *, true AS part_made, NULL::uuid AS part_team_id
        FROM ${sessionModelUsage} WHERE ${ofPairs}) AS ${sessionModelUsage}`,
      madeOf: (createdAt, sessionId) =>
        sql`${inPeriod(createdAt)} AND ${ofSession(sessionId)}`,
      call: eq(providerUsage.sessionId, sessions.id),
      turn: () => sql`TRUE`,
      seconds: () => runSeconds,
    };
  }
  // The parts asked for, of a relation that names each one's team and start.
  const picked = (parts: SQL, name: SQL, agentId: SQL) => {
    const asked = [
      ...(teamId === undefined ? [] : [sql`part_team_id = ${teamId}`]),
      ...(agent?.spans === undefined
        ? []
        : [withinSpans(agentId, sql`part_team_since`, agent.spans)]),
    ];
    return asked.length === 0
      ? parts
      : sql`(SELECT * FROM ${parts} WHERE ${sql.join(asked, sql` AND `)}) AS ${name}`;
  };
  // Of one agent alone, when its spans are asked about.
  const agentId = sql`${agent?.agentId ?? null}::uuid`;
  const read = picked(sessionParts(where), sql`${sessions}`, agentId);
  const of = (part: string, column: "since" | "until") =>
    sql.raw(`"${part}"."part_${column}"`);
  return {
    cut,
    sessions: read,
    pairs: picked(pairParts(ofPairs), sql`${sessionModelUsage}`, agentId),
    madeOf: (createdAt, sessionId) =>
      sql`${inPeriod(createdAt)} AND ${sessionId} IN
        (SELECT ${sessions.id} FROM ${read} WHERE ${sessionPart.made})`,
    call: sql`${providerUsage.sessionId} = ${sessions.id}
      AND ${providerUsage.recordedAt} >= ${sessionPart.since}
      AND ${providerUsage.recordedAt} < ${sessionPart.until}`,
    turn: (part) => turnWithin(of(part, "since"), of(part, "until")),
    seconds: (part) => runSecondsWithin(of(part, "since"), of(part, "until")),
  };
}

const HOUR_WRITES = sessionModelUsage.cacheCreation1hInputTokens;
const PAIR_FIGURES = [
  [sessionModelUsage.inputTokens, providerUsage.inputTokens],
  [sessionModelUsage.outputTokens, providerUsage.outputTokens],
  [sessionModelUsage.cacheReadInputTokens, providerUsage.cacheReadInputTokens],
  [
    sessionModelUsage.cacheCreationInputTokens,
    providerUsage.cacheCreationInputTokens,
  ],
  [HOUR_WRITES, providerUsage.cacheCreation1hInputTokens],
  [sessionModelUsage.costUsd, providerUsage.costUsd],
] as const;

/** The rows of session_model_usage `where` keeps, as `sessionParts` has them. */
function pairParts(where: SQL): SQL {
  const pair = sql`${sessionModelUsage.sessionId}, ${sessionModelUsage.model},
    ${sessionModelUsage.sessionCreatedAt}, ${sessionModelUsage.agentId}`;
  const madeAt = sql`${sessionModelUsage.sessionCreatedAt}`;
  const from = (at: SQL) => sql`FROM ${sessionModelUsage}
    LEFT JOIN ${agentTeamPeriods} tp ON ${periodAt(sql`${sessionModelUsage.agentId}`, at)}`;
  const first = sql`(lp.started_at = tp.started_at)`;
  const list = (figure: (figure: (typeof PAIR_FIGURES)[number]) => SQL) =>
    sql.join(PAIR_FIGURES.map(figure), sql`, `);
  return sql`(
    SELECT ${pair}, ${list(([whole]) => sql`${whole}`)},
      true AS part_made, tp.team_id AS part_team_id, tp.started_at AS part_team_since
    ${from(madeAt)}
    WHERE ${where} AND (tp.ended_at IS NULL OR tp.ended_at = 'infinity')
    UNION ALL
    SELECT ${pair}, part.*
    ${from(unindexed(madeAt))}
    CROSS JOIN LATERAL (
      SELECT ${list(
        ([whole, own]) =>
          sql`${partOf(
            whole === HOUR_WRITES
              ? sql`coalesce(${whole}, ${callsCacheHourWrites(
                  sql`${sessionModelUsage.sessionId}`,
                  sql`${sessionModelUsage.model}`,
                )})`
              : sql`${whole}`,
            sql`sum(${own})`,
            first,
          )} AS ${sql.identifier(whole.name)}`,
      )},
        ${first} AS part_made, lp.team_id AS part_team_id, lp.started_at AS part_team_since
      FROM ${agentTeamPeriods} lp
      LEFT JOIN ${providerUsage} ON ${providerUsage.sessionId} = ${sessionModelUsage.sessionId}
        AND ${providerUsage.model} = ${sessionModelUsage.model}
        AND ${providerUsage.recordedAt} >= lp.started_at
        AND ${providerUsage.recordedAt} < lp.ended_at
      WHERE lp.agent_id = tp.agent_id AND lp.started_at >= tp.started_at
      GROUP BY lp.team_id, lp.started_at, lp.ended_at
      HAVING ${first} OR count(${providerUsage.exchangeId}) > 0
    ) part
    WHERE ${where} AND tp.ended_at < 'infinity'
  ) AS ${sessionModelUsage}`;
}
