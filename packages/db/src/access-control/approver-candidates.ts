import {
  WORKSPACE_MANAGER_ROLES,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import type { ApproverCandidate } from "@werft-ai/platform";
import { and, asc, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { memberships, users } from "../schema.ts";
import { agentRelationOf, hasAgentRelation } from "./relations.ts";

// Candidates read at a time. A reader goes on to the next page until it has
// what it needs, so a managing team bigger than one page loses no member.
const APPROVER_CANDIDATES_PAGE_SIZE = 500;

/** SessionShareStore.approverCandidatePages. */
export async function* approverCandidatePages(
  db: Database,
  workspaceId: string,
  agentId: string | null,
  requesterUserId: string | null,
  pageSize = APPROVER_CANDIDATES_PAGE_SIZE,
): AsyncGenerator<ApproverCandidate[]> {
  if (!UUID.test(workspaceId)) return;
  const agent =
    agentId !== null && UUID.test(agentId) ? agentId.toLowerCase() : null;
  const requester =
    requesterUserId !== null && UUID.test(requesterUserId)
      ? requesterUserId.toLowerCase()
      : null;
  // The requester first, then by user id: past the requester a page goes on
  // after the last id the one before ended at.
  const order = [
    ...(requester === null
      ? []
      : [sql`(${memberships.userId} = ${requester}) DESC`]),
    asc(memberships.userId),
  ];
  let after: string | null = null;
  for (;;) {
    const rows = await db
      .select({
        userId: memberships.userId,
        role: memberships.role,
        agentRelation:
          agent === null
            ? sql<null>`null`
            : agentRelationOf(db, workspaceId, memberships.userId, agent),
      })
      .from(memberships)
      .innerJoin(
        users,
        and(eq(users.id, memberships.userId), isNull(users.disabledAt)),
      )
      .where(
        and(
          eq(memberships.workspaceId, workspaceId),
          isNull(memberships.disabledAt),
          or(
            inArray(memberships.role, [...WORKSPACE_MANAGER_ROLES]),
            requester === null ? undefined : eq(memberships.userId, requester),
            agent === null
              ? undefined
              : hasAgentRelation(
                  db,
                  workspaceId,
                  memberships.userId,
                  agent,
                  "team_member",
                ),
          ),
          requester === null || after === null
            ? undefined
            : ne(memberships.userId, requester),
          after === null || after === requester
            ? undefined
            : gt(memberships.userId, after),
        ),
      )
      .orderBy(...order)
      .limit(pageSize);
    if (rows.length > 0) {
      yield rows.map((row) => ({
        userId: row.userId,
        role: row.role as WorkspaceRole,
        agentRelation: row.agentRelation,
      }));
    }
    const last = rows.at(-1);
    if (rows.length < pageSize || last === undefined) return;
    after = last.userId;
  }
}
