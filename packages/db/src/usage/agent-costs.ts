import { and, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  conversationCalls,
  sessions,
} from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { rowsOf } from "../statement-rows.ts";
import { talkCost, talkFrom } from "./talk-cost.ts";

/**
 * Each named agent of the workspace, not deleted, with its spend since
 * `since` as the usage breakdown by agent adds it: its sessions' cost and its
 * conversation calls' beside them, a released call adding nothing. Summed as
 * numerics and turned into whole millionths of a dollar once, at the end.
 */
export async function agentCostsOf(
  db: Database,
  ownerId: string,
  agentIds: readonly string[],
  since: Date,
): Promise<ReadonlyMap<string, number>> {
  if (agentIds.length === 0) return new Map();
  const from = sql`${since.toISOString()}::timestamptz`;
  const picked = db
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        eq(agents.workspaceId, ownerId),
        inArray(agents.id, [...agentIds]),
        notDeleted(agents),
      ),
    );
  const rows = rowsOf<{ agent_id: string; micros: string }>(
    await db.execute(sql`
      WITH picked AS (${picked}),
      spent AS (
        SELECT ${agentReleases.agentId} AS agent_id, sum(${sessions.costUsd}) AS cost
        FROM ${sessions}
        JOIN ${agentReleases} ON ${agentReleases.id} = ${sessions.agentReleaseId}
        WHERE ${sessions.ownerId} = ${ownerId}
          AND ${sessions.createdAt} >= ${from}
          AND ${agentReleases.agentId} IN (SELECT id FROM picked)
        GROUP BY 1
      ),
      talk AS (
        SELECT ${conversationCalls.agentId} AS agent_id, sum(${talkCost}) AS cost
        FROM ${talkFrom}
        WHERE ${conversationCalls.workspaceId} = ${ownerId}
          AND ${conversationCalls.createdAt} >= ${from}
          AND ${conversationCalls.state} <> 'released'
          AND ${conversationCalls.agentId} IN (SELECT id FROM picked)
        GROUP BY 1
      )
      SELECT picked.id::text AS agent_id,
             round((coalesce(spent.cost, 0) + coalesce(talk.cost, 0)) * 1000000)::bigint::text AS micros
      FROM picked
      LEFT JOIN spent ON spent.agent_id = picked.id
      LEFT JOIN talk ON talk.agent_id = picked.id`),
  );
  const byId = new Map(rows.map((row) => [row.agent_id, Number(row.micros)]));
  // In the order asked, as the list that asked shows them.
  return new Map(
    agentIds.flatMap((id) => {
      const micros = byId.get(id);
      return micros === undefined ? [] : [[id, micros] as const];
    }),
  );
}
