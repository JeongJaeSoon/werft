import { workerRuntimeSchema } from "@werft-ai/contracts";
import type { UsageReader } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  agentTeamPeriods,
  memberTeams,
  sessions,
  workerLaunches,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { periodBounds } from "./usage-filter.ts";

/** `UsageReader.usageSeatTime` over the worker launches. */
export async function readSeatTime(
  db: Database,
  ...[reach, period]: Parameters<UsageReader["usageSeatTime"]>
): ReturnType<UsageReader["usageSeatTime"]> {
  const { since, until } = periodBounds(period);
  const rows = rowsOf<{
    read_at: Date | string;
    until: Date | string;
    // Null on the one row of a period with no seat held.
    runtime: string | null;
    team_id: string | null;
    team_name: string | null;
    agent_count: number;
    seat_seconds: number | string;
  }>(
    await db.execute(sql`
      SELECT now() AS read_at, ${until} AS until, held.*
      FROM (SELECT 1) AS one
      LEFT JOIN (
        SELECT coalesce(${workerLaunches.runtime}, 'standard') AS runtime,
               ${memberTeams.id}::text AS team_id,
               ${memberTeams.name} AS team_name,
               count(DISTINCT ${agents.id})::int AS agent_count,
               round(sum(extract(epoch FROM
                 least(coalesce(${workerLaunches.slotReleasedAt}, now()), ${until}, tp.ended_at)
                 - greatest(${workerLaunches.slotReservedAt}, ${since}, tp.started_at)
               )))::bigint AS seat_seconds
        FROM ${workerLaunches}
        JOIN ${sessions} ON ${sessions.id} = ${workerLaunches.sessionId}
        LEFT JOIN ${agentReleases} ON ${agentReleases.id} = ${sessions.agentReleaseId}
        LEFT JOIN ${agents} ON ${agents.id} = ${agentReleases.agentId}
        -- One row per team that managed the agent while the seat was held in the
        -- period, each with its own part; least and greatest pass nulls over.
        LEFT JOIN ${agentTeamPeriods} tp ON tp.agent_id = ${agents.id}
          AND tp.started_at < least(coalesce(${workerLaunches.slotReleasedAt}, now()), ${until})
          AND tp.ended_at > greatest(${workerLaunches.slotReservedAt}, ${since})
        LEFT JOIN ${memberTeams} ON ${memberTeams.id} = tp.team_id
        WHERE ${and(
          eq(sessions.ownerId, reach.ownerId),
          reach.agentId === undefined
            ? undefined
            : eq(agents.id, reach.agentId),
          reach.teamId === undefined
            ? undefined
            : sql`tp.team_id = ${reach.teamId}`,
        )}
          AND ${workerLaunches.slotReservedAt} < least(${until}, now())
          AND (${workerLaunches.slotReleasedAt} IS NULL
            OR ${workerLaunches.slotReleasedAt} > ${since})
        GROUP BY 1, ${memberTeams.id}, ${memberTeams.name}
      ) AS held ON TRUE
      ORDER BY held.seat_seconds DESC, held.team_name NULLS LAST,
               held.team_id, held.runtime`),
  );
  const [first] = rows;
  if (!first) throw new Error("usage seat time read returned no row");
  return {
    readAt: new Date(first.read_at),
    until: new Date(first.until),
    rows: rows.flatMap((row) =>
      row.runtime === null
        ? []
        : [
            {
              team:
                row.team_id === null
                  ? null
                  : { id: row.team_id, name: String(row.team_name) },
              runtime: workerRuntimeSchema.parse(row.runtime),
              agentCount: row.agent_count,
              seatSeconds: Number(row.seat_seconds),
            },
          ],
    ),
  };
}
