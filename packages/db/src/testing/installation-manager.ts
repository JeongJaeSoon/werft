import type { Database } from "../queries.ts";
import { memberships, users } from "../schema.ts";

export async function insertInstallationManager(
  db: Database,
  workspaceId: string,
  userId: string,
) {
  await db
    .insert(users)
    .values({
      id: userId,
      email: `${userId}@example.invalid`,
      displayName: "Admin",
    })
    .onConflictDoNothing();
  await db
    .insert(memberships)
    .values({ workspaceId, userId, role: "admin" })
    .onConflictDoNothing();
}
