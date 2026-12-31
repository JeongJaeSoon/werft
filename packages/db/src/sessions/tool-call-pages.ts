import type {
  UsageSummaryFilter,
  UsageToolCallRecord,
  UsageToolCallsFilter,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  agentNamedInSession,
  sessionVisibleTo,
} from "../access-control/index.ts";
import {
  decodeToolCallCursor,
  encodeToolCallCursor,
  rethrowCursorCastError,
  type ToolCallCursor,
} from "../cursors.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionCleanedUp } from "./cleanup-hidden.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";
import { periodParts, scopeOf } from "./tool-calls.ts";

const stamp = (date: Date) => sql`${date.toISOString()}::timestamptz`;
const utcDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// The orders match tool_calls_recent_idx and tool_calls_slowest_idx.
function order(sort: ToolCallCursor["sort"]): SQL {
  return sort === "recent"
    ? sql`c.at DESC NULLS LAST, c.use_event_id DESC NULLS LAST, c.ord DESC NULLS LAST`
    : sql`c.ms DESC NULLS LAST, c.use_event_id DESC NULLS LAST, c.ord DESC NULLS LAST`;
}

function after(cursor: ToolCallCursor | undefined): SQL {
  if (cursor === undefined) return sql`true`;
  const tie = sql`(c.use_event_id, c.ord) < (${cursor.id}, ${cursor.ord})`;
  if (cursor.sort === "recent") {
    return sql`(c.at, c.use_event_id, c.ord) < (${cursor.at}::timestamptz, ${cursor.id}, ${cursor.ord})`;
  }
  // Untimed calls come last, after every timed one.
  return cursor.ms === null
    ? sql`(c.ms IS NULL AND ${tie})`
    : sql`(c.ms < ${cursor.ms} OR (c.ms = ${cursor.ms} AND ${tie}) OR c.ms IS NULL)`;
}

/**
 * One page of a tool's calls whose tool_use was stored in [since, until), of
 * the sessions the caller may read: in the caller's owner partition (installation
 * scope crosses owners, where a workspace share means nothing to this caller),
 * by sessionVisibleTo, and not hidden by the cleanup of unused sessions.
 */
export async function toolCallPage(
  db: Database,
  filter: UsageSummaryFilter,
  options: UsageToolCallsFilter & { until: Date },
  sources: Pick<SessionSourceParticipation, "servedTitle">,
): Promise<{ calls: UsageToolCallRecord[]; nextCursor: string | null }> {
  const scope = scopeOf(filter, options.agentId);
  const cursor =
    options.cursor === undefined
      ? undefined
      : decodeToolCallCursor(options.cursor, options.sort);
  const result = await db
    .execute(sql`
      SELECT c.use_event_id, c.ord, c.at, c.at::text AS at_text, c.ms, c.outcome,
        a.name AS agent, ar.agent_id IS NOT NULL AND a.id IS NULL AS agent_hidden,
        s.id AS session_id,
        ${sources.servedTitle("s", { db, viewer: options.viewer })} AS title
      FROM tool_calls c
      JOIN sessions s ON s.id = c.session_id
      LEFT JOIN agent_releases ar ON ar.id = s.agent_release_id
      LEFT JOIN agents a ON a.id = ar.agent_id
        AND ${agentNamedInSession(db, sql`a.workspace_id`, options.viewer, sql`a.id`)}
      WHERE c.name = ${options.name}
        AND c.created_at >= ${stamp(options.period.since)}
        AND c.created_at < ${stamp(options.until)}
        AND ${scope.sessions}${options.outcome === undefined ? sql`` : sql` AND c.outcome = ${options.outcome}`}
        AND ${after(cursor)}
        AND EXISTS (
          SELECT 1 FROM sessions
          WHERE sessions.id = c.session_id AND sessions.owner_id = ${options.ownerId}
            AND ${sessionVisibleTo(db, options.viewer)}
            AND NOT ${sessionCleanedUp(sql`c.session_id`)}
        )
      ORDER BY ${order(options.sort)}
      LIMIT ${options.limit + 1}`)
    .catch(rethrowCursorCastError);
  const rows = rowsOf<{
    use_event_id: string | number;
    ord: number;
    at: Date | string;
    at_text: string;
    ms: string | number | null;
    outcome: UsageToolCallRecord["outcome"];
    agent: string | null;
    agent_hidden: boolean;
    session_id: string;
    title: string | null;
  }>(result);
  const page = rows.slice(0, options.limit);
  const last = page.at(-1);
  const nextCursor =
    rows.length > options.limit && last
      ? encodeToolCallCursor(
          options.sort === "recent"
            ? {
                sort: "recent",
                at: last.at_text,
                id: Number(last.use_event_id),
                ord: last.ord,
              }
            : {
                sort: "slowest",
                ms: last.ms === null ? null : Number(last.ms),
                id: Number(last.use_event_id),
                ord: last.ord,
              },
        )
      : null;
  return {
    calls: page.map((row) => ({
      useEventId: Number(row.use_event_id),
      sessionId: row.session_id,
      title: row.title,
      agent: row.agent,
      agentHidden: row.agent_hidden,
      occurredAt: new Date(row.at),
      durationMs: row.ms === null ? null : Number(row.ms),
      outcome: row.outcome,
    })),
    nextCursor,
  };
}

/**
 * Calls of one tool, or of every tool without `name`, per UTC date of
 * [since, until), every date the period touches and zeros included, read as
 * periodParts splits the period.
 */
export async function toolCallDays(
  db: Database,
  filter: UsageSummaryFilter,
  options: { name?: string; since: Date; until?: Date; agentId?: string },
): Promise<{ date: string; calls: number; failed: number }[]> {
  const scope = scopeOf(filter, options.agentId);
  const { days, ends, until: end } = periodParts(options.since, options.until);
  const since = options.since.getTime();
  const until = end.getTime();
  const named = (column: SQL) =>
    options.name === undefined ? sql`true` : sql`${column} = ${options.name}`;
  const result = await db.execute(sql`
    WITH dates AS (
      SELECT generate_series(${utcDate(since)}::date, ${utcDate(until - 1)}::date, interval '1 day')::date AS day
    ),
    counted AS (
      SELECT day, calls, failed FROM tool_call_days
      WHERE scope_key = ${scope.scopeKey} AND agent_key = ${scope.agentKey}
        AND ${named(sql`name`)} AND ${days}
      UNION ALL
      SELECT (c.created_at AT TIME ZONE 'UTC')::date, 1, (c.outcome = 'failed')::integer
      FROM tool_calls c JOIN sessions s ON s.id = c.session_id
      WHERE ${named(sql`c.name`)} AND (${ends}) AND ${scope.sessions}
    )
    SELECT dates.day::text AS date, coalesce(sum(counted.calls), 0) AS calls,
      coalesce(sum(counted.failed), 0) AS failed
    FROM dates LEFT JOIN counted ON counted.day = dates.day
    GROUP BY dates.day
    ORDER BY dates.day`);
  return rowsOf<{
    date: string;
    calls: string | number;
    failed: string | number;
  }>(result).map((row) => ({
    date: row.date,
    calls: Number(row.calls),
    failed: Number(row.failed),
  }));
}

/**
 * As toolCallDays, per UTC hour. No table holds hours, so it reads the calls
 * one by one: for a period of a day at most.
 */
export async function toolCallHours(
  db: Database,
  filter: UsageSummaryFilter,
  options: { name?: string; since: Date; until: Date; agentId?: string },
): Promise<{ since: Date; calls: number; failed: number }[]> {
  const scope = scopeOf(filter, options.agentId);
  const named =
    options.name === undefined ? sql`true` : sql`c.name = ${options.name}`;
  const hourOf = (at: SQL) => sql`date_trunc('hour', ${at}, 'UTC')`;
  const result = await db.execute(sql`
    WITH hours AS (
      SELECT generate_series(${hourOf(stamp(options.since))},
        ${hourOf(sql`${stamp(options.until)} - interval '1 microsecond'`)},
        interval '1 hour') AS hour
    ),
    counted AS (
      SELECT ${hourOf(sql`c.created_at`)} AS hour, count(*) AS calls,
        count(*) FILTER (WHERE c.outcome = 'failed') AS failed
      FROM tool_calls c JOIN sessions s ON s.id = c.session_id
      WHERE ${named} AND c.created_at >= ${stamp(options.since)}
        AND c.created_at < ${stamp(options.until)} AND ${scope.sessions}
      GROUP BY 1
    )
    SELECT hours.hour, coalesce(counted.calls, 0) AS calls,
      coalesce(counted.failed, 0) AS failed
    FROM hours LEFT JOIN counted USING (hour)
    ORDER BY hours.hour`);
  return rowsOf<{
    hour: Date | string;
    calls: string | number;
    failed: string | number;
  }>(result).map((row) => ({
    since: new Date(row.hour),
    calls: Number(row.calls),
    failed: Number(row.failed),
  }));
}
