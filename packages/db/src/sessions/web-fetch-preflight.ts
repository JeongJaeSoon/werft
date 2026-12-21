import { eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { workspaces } from "../schema.ts";
import type { SessionRow } from "./fence.ts";

// Anything but a stored `false` keeps the check on, as before the setting.
export async function webFetchPreflightSkipped(
  tx: Database,
  session: SessionRow,
): Promise<boolean> {
  if (session.workspaceId === null) return false;
  const [row] = await tx
    .select({
      skipped: sql<boolean>`coalesce(${workspaces.settings} -> 'web_fetch_preflight' = 'false'::jsonb, false)`,
    })
    .from(workspaces)
    .where(eq(workspaces.id, session.workspaceId))
    .limit(1);
  return row?.skipped === true;
}
