import type { AgentUsageSpan } from "@werft-ai/platform";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import { withinSpans } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  conversationCalls,
  sessions,
} from "../schema.ts";
import { sessionPart, sessionParts, wholeSessions } from "../sessions/index.ts";
import { notDeleted } from "../soft-delete.ts";
import { rowsOf } from "../statement-rows.ts";
import { talkCost, talkFrom } from "./talk-cost.ts";

/**
 * Each named agent of the workspace, not deleted, with its spend since
 * `since` as the usage breakdown by agent adds it: its sessions' cost and its
 * conversation calls' beside them, a released call adding nothing. With
 * `spans`, of what was spent in one of them alone. Summed as numerics and
 * turned into whole millionths of a dollar once, at the end.
 */
export async function agentCostsOf(
  db: Database,
  ownerId: string,
  agentIds: readonly string[],
  since: Date,
  spans?: readonly AgentUsageSpan[],
): Promise<ReadonlyMap<string, number>> {
  if (agentIds.length === 0) return new Map();
  const from = sql`${since.toISOString()}::timestamptz`;
  const asked = new Set(agentIds.map((id) => id.toLowerCase()));
  const read = spans?.filter((span) => asked.has(span.agentId));
  const spent = (agentId: SQL, at: SQL) =>
    read === undefined ? sql`true` : withinSpans(agentId, at, read);
  const ofPicked = sql`${sessions.ownerId} = ${ownerId}
    AND ${sessions.createdAt} >= ${from}
    AND ${sessions.agentReleaseId} IN (SELECT id FROM ${agentReleases}
      WHERE agent_id IN (SELECT id FROM picked))`;
  const picked = db
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        eq(agents.workspaceId, ownerId),
        inArray(
          agents.id,
          read === undefined ? [...agentIds] : read.map((span) => span.agentId),
        ),
        notDeleted(agents),
      ),
    );
  const rows = rowsOf<{ agent_id: string; micros: string }>(
    await db.execute(sql`
      WITH picked AS (${picked}),
      spent AS (
        SELECT ${agentReleases.agentId} AS agent_id, sum(${sessionPart.costUsd}) AS cost
        FROM ${read === undefined ? wholeSessions(ofPicked) : sessionParts(ofPicked)}
        JOIN ${agentReleases} ON ${agentReleases.id} = ${sessions.agentReleaseId}
        WHERE ${spent(sql`${agentReleases.agentId}`, sessionPart.teamSince)}
        GROUP BY 1
      ),
      talk AS (
        SELECT ${conversationCalls.agentId} AS agent_id, sum(${talkCost}) AS cost
        FROM ${talkFrom}
        WHERE ${conversationCalls.workspaceId} = ${ownerId}
          AND ${conversationCalls.createdAt} >= ${from}
          AND ${conversationCalls.state} <> 'released'
          AND ${conversationCalls.agentId} IN (SELECT id FROM picked)
          AND ${spent(sql`${conversationCalls.agentId}`, sql`${conversationCalls.createdAt}`)}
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
