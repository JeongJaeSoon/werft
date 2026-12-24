import { and, eq, exists, isNotNull, ne, not, or, type SQL } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { memberships, sessions, users } from "../schema.ts";
import { sessionCleanedUp } from "./cleanup-hidden.ts";

/**
 * An open session whose requester is no longer a live member of its
 * workspace. The session list, its counts and an agent's total of them all
 * read this, so the numbers agree.
 */
export const requesterDeparted = (db: Database): SQL =>
  and(
    ne(sessions.admissionState, "closed"),
    not(sessionCleanedUp(sessions.id)),
    exists(
      db
        .select({ userId: memberships.userId })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(
          and(
            eq(memberships.userId, sessions.createdByUserId),
            eq(memberships.workspaceId, sessions.workspaceId),
            or(isNotNull(memberships.disabledAt), isNotNull(users.disabledAt)),
          ),
        ),
    ),
  ) as SQL;
