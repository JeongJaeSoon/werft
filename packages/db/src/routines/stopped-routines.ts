import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { pausedReasonOf, type StoredPause } from "./shared-channel-routines.ts";
import { routineNameShownTo } from "./shown-names.ts";

/**
 * The routines of `agentIds` that stopped without a person pausing them, those
 * alone a guest may see where `guest`. In the order they were made: one by
 * name would tell of what is hidden in it.
 */
export async function stoppedRoutines(
  db: Database,
  workspaceId: string,
  agentIds: readonly string[],
  guest: boolean,
) {
  if (agentIds.length === 0) return [];
  const ids: SQL = sql.join(
    agentIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  return rowsOf<
    StoredPause & {
      id: string;
      name: string;
      shown_to: string | null;
      agent_id: string;
    }
  >(
    await db.execute(sql`
      SELECT id, name, ${routineNameShownTo("routines")} AS shown_to,
        agent_id::text AS agent_id, paused_reason,
        channel_shared_at, resumed_at
      FROM routines
      WHERE workspace_id = ${workspaceId}::uuid AND state = 'paused'
        AND agent_id IN (${ids})
        ${guest ? sql`AND told_updates IS NULL` : sql``}
      ORDER BY created_at, id`),
  ).flatMap((row) => {
    const pausedReason = pausedReasonOf(row);
    return pausedReason === "person"
      ? []
      : [
          {
            id: row.id,
            name: row.name,
            nameShownTo: row.shown_to,
            agentId: row.agent_id,
            pausedReason,
          },
        ];
  });
}
