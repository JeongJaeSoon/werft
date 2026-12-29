import type { ListMemberCandidatesQuery } from "@werft-ai/contracts";
import type { MemberCandidatePage } from "@werft-ai/platform";
import { and, asc, eq, isNull, not, type SQL, sql } from "drizzle-orm";
import { containsPattern } from "../control-shared.ts";
import {
  decodeMemberCursor,
  encodeMemberCursor,
  refuseUncastCursor,
} from "../cursors.ts";
import type { Database } from "../queries.ts";
import { memberships, users } from "../schema.ts";
import { shownName } from "./user-names.ts";

/**
 * The workspace's active members `taken` is not true of, to pick one from. The
 * reader need not read the member list, so a search matches the shown name and
 * never the email.
 */
export async function memberCandidates(
  db: Database,
  workspaceId: string,
  query: ListMemberCandidatesQuery,
  taken: SQL,
): Promise<MemberCandidatePage> {
  const cursor = query.cursor ? decodeMemberCursor(query.cursor) : null;
  const rows = await db
    .select({
      userId: memberships.userId,
      displayName: shownName(users),
      cursorAt: sql<string>`${memberships.createdAt}::text`,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        eq(memberships.workspaceId, workspaceId),
        isNull(memberships.disabledAt),
        isNull(users.disabledAt),
        not(taken),
        query.q === undefined
          ? undefined
          : sql`${shownName(users)} ILIKE ${containsPattern(query.q)}`,
        cursor
          ? sql`(${memberships.createdAt}, ${memberships.userId}) > (${cursor.created_at}::timestamptz, ${cursor.user_id}::uuid)`
          : undefined,
      ),
    )
    .orderBy(asc(memberships.createdAt), asc(memberships.userId))
    .limit(query.limit + 1)
    .catch(refuseUncastCursor);
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    items: page.map(({ userId, displayName }) => ({ userId, displayName })),
    nextCursor:
      rows.length > query.limit && last
        ? encodeMemberCursor({
            created_at: last.cursorAt,
            user_id: last.userId,
          })
        : null,
  };
}
