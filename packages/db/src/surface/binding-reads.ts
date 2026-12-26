import type { SurfaceBindingRecord } from "@werft-ai/platform";
import { and, eq, isNotNull, isNull, or } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { surfaceBindings } from "../schema.ts";
import { bindingColumns, recordOf } from "./surface-binding-record.ts";

// Live, or revoked with a stop it still marks: the stop outlives it.
export async function findBinding(
  db: Database,
  workspaceId: string,
  bindingId: string,
): Promise<SurfaceBindingRecord | null> {
  if (!UUID.test(workspaceId) || !UUID.test(bindingId)) return null;
  const [found] = await db
    .select(bindingColumns)
    .from(surfaceBindings)
    .where(
      and(
        eq(surfaceBindings.id, bindingId.toLowerCase()),
        eq(surfaceBindings.workspaceId, workspaceId),
        or(
          isNull(surfaceBindings.revokedAt),
          isNotNull(surfaceBindings.emergencyStoppedAt),
        ),
      ),
    )
    .limit(1);
  return found ? recordOf(found) : null;
}
