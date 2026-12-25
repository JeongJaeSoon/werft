import type { IdentityWorkspace } from "@werft-ai/platform";
import { eq, getTableColumns } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { users, workspaces } from "../schema.ts";

/** A workspace, with its primary owner's name when it has one. */
export async function findWorkspace(
  db: Database,
  workspaceId: string,
): Promise<IdentityWorkspace | null> {
  const [row] = await db
    .select({
      ...getTableColumns(workspaces),
      primaryOwnerName: users.displayName,
    })
    .from(workspaces)
    .leftJoin(users, eq(users.id, workspaces.primaryOwnerUserId))
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  return row ?? null;
}
