import type { MemoryAccess } from "@werft-ai/contracts";
import {
  MANAGEMENT_ROLES,
  type Principal,
  type SetMemoryCeilingResult,
} from "@werft-ai/platform";
import { eq, type SQL, sql } from "drizzle-orm";
import { lockedRole } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { memoryWorkspaceSettings } from "../schema.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";

/** A workspace's ceiling on its agents' memory access; no row is read-write. */
export const memoryCeilingOf = (workspaceId: SQL | unknown) =>
  sql<string>`coalesce((SELECT c.access_ceiling FROM ${memoryWorkspaceSettings} c WHERE c.workspace_id = ${workspaceId}), 'read_write')`;

/**
 * Saves the ceiling while `actorUserId` is still an active admin of the
 * workspace, under the same membership lock offboarding takes. A change
 * writes its receipt with it; the value before is read-write when no row
 * was stored, as every reader takes it.
 */
export function setMemoryCeiling(
  db: Database,
  input: {
    workspaceId: string;
    actorUserId: string;
    principal: Principal;
    ceiling: MemoryAccess;
  },
): Promise<SetMemoryCeilingResult> {
  return db.transaction(async (tx) => {
    const role = await lockedRole(tx, input.workspaceId, input.actorUserId);
    if (
      role === null ||
      !(MANAGEMENT_ROLES["workspace.manage"] ?? []).includes(role)
    ) {
      return { outcome: "actor_inactive" as const };
    }
    const [row] = await tx
      .select({ ceiling: memoryWorkspaceSettings.accessCeiling })
      .from(memoryWorkspaceSettings)
      .where(eq(memoryWorkspaceSettings.workspaceId, input.workspaceId))
      .for("update");
    const before = (row?.ceiling ?? "read_write") as MemoryAccess;
    if (before === input.ceiling) {
      return { outcome: "saved" as const, receiptId: null };
    }
    await tx
      .insert(memoryWorkspaceSettings)
      .values({ workspaceId: input.workspaceId, accessCeiling: input.ceiling })
      .onConflictDoUpdate({
        target: memoryWorkspaceSettings.workspaceId,
        set: { accessCeiling: input.ceiling, updatedAt: sql`now()` },
      });
    const receiptId = await writeSucceededReceipt(tx, input.principal, {
      operation: "set_memory_ceiling",
      resource: { kind: "workspace", id: input.workspaceId },
      workspaceId: input.workspaceId,
      result: {
        access_ceiling_before: before,
        access_ceiling_after: input.ceiling,
      },
    });
    return { outcome: "saved" as const, receiptId };
  });
}
