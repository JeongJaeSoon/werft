import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { pausedReasonOf, type StoredPause } from "./shared-channel-routines.ts";

/** The routines of `agentIds` that stopped without a person pausing them. */
export async function stoppedRoutines(
  db: Database,
  workspaceId: string,
  agentIds: readonly string[],
) {
  if (agentIds.length === 0) return [];
  const ids: SQL = sql.join(
    agentIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  return rowsOf<StoredPause & { id: string; name: string; agent_id: string }>(
    await db.execute(sql`
      SELECT id, name, agent_id::text AS agent_id, paused_reason,
        channel_shared_at, resumed_at
      FROM routines
      WHERE workspace_id = ${workspaceId}::uuid AND state = 'paused'
        AND agent_id IN (${ids})
      ORDER BY name, id`),
  ).flatMap((row) => {
    const pausedReason = pausedReasonOf(row);
    return pausedReason === "person"
      ? []
      : [{ id: row.id, name: row.name, agentId: row.agent_id, pausedReason }];
  });
}
