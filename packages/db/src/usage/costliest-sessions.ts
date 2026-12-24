import type { UsageReader } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import {
  agentsNamedInSessions,
  sessionCostSeenBy,
  sessionStarter,
  sessionVisibleTo,
} from "../access-control/index.ts";
import { servedTitle } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  providerUsage,
  sessions,
  turns,
  users,
} from "../schema.ts";
import { sessionCleanedUp } from "../sessions/index.ts";
import { executeWithoutJit } from "./execute-without-jit.ts";
import { incomplete, ran, runSeconds } from "./session-figures.ts";
import { periodBounds, startedBy } from "./usage-filter.ts";

/**
 * `UsageReader.usageSessions`. What the viewer may not see is left out before
 * the order and the limit, so neither tells that it was there. The turns are
 * read for the listed sessions alone.
 */
export async function readCostliestSessions(
  db: Database,
  ...[filter, options]: Parameters<UsageReader["usageSessions"]>
): ReturnType<UsageReader["usageSessions"]> {
  const { since, until } = periodBounds(options.period);
  const rows = await executeWithoutJit<{
    read_at: Date | string;
    until: Date | string;
    // Null on the one row of a period with nothing to list.
    session_id: string | null;
    title: string | null;
    agent_id: string | null;
    agent_name: string | null;
    user_id: string | null;
    display_name: string | null;
    created_at: Date | string;
    cost_usd: string;
    cost_complete: boolean;
    provider_tokens: number | string;
    run_seconds: number | string;
  }>(
    db,
    sql`
      WITH costliest AS (
        SELECT ${sessions.id} AS id
        FROM ${sessions}
        WHERE ${and(
          eq(sessions.ownerId, options.ownerId),
          startedBy(filter),
          sql`${sessions.createdAt} >= ${since}`,
          sql`${sessions.createdAt} < ${until}`,
          sql`${sessions.costUsd} > 0`,
          sql`NOT ${sessionCleanedUp(sessions.id)}`,
          sessionVisibleTo(db, options.viewer),
          sessionCostSeenBy(db, options.viewer),
        )}
        ORDER BY ${sessions.costUsd} DESC, ${sessions.id}
        LIMIT ${options.limit}
      )
      SELECT now() AS read_at, ${until} AS until, listed.*
      FROM (SELECT 1) AS one
      LEFT JOIN (
        SELECT ${sessions.id} AS session_id,
          ${servedTitle("sessions")} AS title,
          a.id AS agent_id, a.name AS agent_name,
          u.id AS user_id, u.display_name,
          ${sessions.createdAt} AS created_at,
          ${sessions.costUsd} AS cost,
          ${sessions.costUsd}::text AS cost_usd,
          NOT EXISTS (SELECT 1 FROM ${turns}
              WHERE ${turns.sessionId} = ${sessions.id} AND ${incomplete})
            AND NOT EXISTS (SELECT 1 FROM ${providerUsage}
              WHERE ${providerUsage.sessionId} = ${sessions.id}
                AND ${providerUsage.priceUnknown}) AS cost_complete,
          ${sessions.providerTokens} AS provider_tokens,
          coalesce((SELECT round(sum(${runSeconds})) FROM ${turns}
            WHERE ${turns.sessionId} = ${sessions.id} AND ${ran}), 0)::bigint
            AS run_seconds
        FROM costliest
        JOIN ${sessions} ON ${sessions.id} = costliest.id
        LEFT JOIN ${agentReleases} r ON r.id = ${sessions.agentReleaseId}
        LEFT JOIN ${agents} a ON a.id = r.agent_id
        LEFT JOIN ${users} u ON u.id = ${sessionStarter}
      ) AS listed ON TRUE
      ORDER BY listed.cost DESC, listed.session_id`,
  );
  const [first] = rows;
  if (!first) throw new Error("usage sessions read returned no row");
  const agentIds = [
    ...new Set(rows.flatMap((row) => (row.agent_id ? [row.agent_id] : []))),
  ];
  const named =
    agentIds.length === 0
      ? new Set<string>()
      : await agentsNamedInSessions(db, options.viewer, agentIds);
  return {
    readAt: new Date(first.read_at),
    until: new Date(first.until),
    sessions: rows.flatMap((row) =>
      row.session_id === null
        ? []
        : [
            {
              sessionId: row.session_id,
              title: row.title,
              agent:
                row.agent_id !== null && named.has(row.agent_id)
                  ? { id: row.agent_id, name: String(row.agent_name) }
                  : null,
              agentHidden: row.agent_id !== null && !named.has(row.agent_id),
              createdBy:
                row.user_id === null
                  ? null
                  : {
                      userId: row.user_id,
                      displayName: String(row.display_name),
                    },
              createdAt: new Date(row.created_at),
              costUsd: row.cost_usd,
              costComplete: row.cost_complete,
              providerTokens: Number(row.provider_tokens),
              runSeconds: Number(row.run_seconds),
            },
          ],
    ),
  };
}
