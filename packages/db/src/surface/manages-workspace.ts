import { roleHolds } from "@werft-ai/platform";
import { and, eq, isNull } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { memberships, users } from "../schema.ts";

/**
 * Whether the user is a live owner of the workspace now, read
 * without a lock: for what a screen offers, not for a write.
 */
export async function managesWorkspace(
  db: Database,
  workspaceId: string,
  userId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ role: memberships.role })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        eq(memberships.workspaceId, workspaceId),
        eq(memberships.userId, userId),
        isNull(memberships.disabledAt),
        isNull(users.disabledAt),
      ),
    )
    .limit(1);
  return roleHolds(row?.role, "workspace.manage");
}
