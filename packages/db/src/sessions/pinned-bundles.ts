import { ENDED_SESSION_STATUSES } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * Sessions of the workspace not ended that started with any of these
 * bundles, one row per session and bundle it pinned.
 */
export async function liveSessionsPinning(
  db: Database,
  workspaceId: string,
  bundleIds: readonly string[],
): Promise<Array<{ sessionId: string; bundleId: string }>> {
  if (bundleIds.length === 0) return [];
  const rows = rowsOf<{ session_id: string; bundle_id: string }>(
    await db.execute(sql`
      SELECT DISTINCT live.id AS session_id, pinned.extension ->> 'bundle_id' AS bundle_id
      FROM ${sessions} live
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(live.extensions) = 'array' THEN live.extensions ELSE '[]'::jsonb END
      ) AS pinned(extension)
      WHERE live.owner_id = ${workspaceId}
        AND live.status NOT IN (${sql.join(
          ENDED_SESSION_STATUSES.map((status) => sql`${status}`),
          sql`, `,
        )})
        AND pinned.extension ->> 'bundle_id' IN (${sql.join(
          bundleIds.map((id) => sql`${id}`),
          sql`, `,
        )})`),
  );
  return rows.map((row) => ({
    sessionId: row.session_id,
    bundleId: row.bundle_id,
  }));
}
