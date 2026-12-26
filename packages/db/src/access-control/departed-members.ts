import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { memberships, users } from "../schema.ts";

/** Those of the people named who are not live members of the workspace now. */
export async function departedMembers(
  db: Database,
  workspaceId: string,
  userIds: readonly string[],
): Promise<string[]> {
  if (userIds.length === 0) return [];
  const live = await db
    .select({ id: memberships.userId })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        eq(memberships.workspaceId, workspaceId),
        inArray(memberships.userId, [...userIds]),
        isNull(memberships.disabledAt),
        isNull(users.disabledAt),
      ),
    );
  const here = new Set(live.map(({ id }) => id));
  return userIds.filter((id) => !here.has(id));
}
