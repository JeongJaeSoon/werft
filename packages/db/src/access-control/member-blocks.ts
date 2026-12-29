import { and, eq, isNotNull, isNull } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { memberships } from "../schema.ts";

/** A membership turned on again. When it was last cut off is kept. */
export const MEMBERSHIP_ON = {
  disabledAt: null,
  disabledVia: null,
  blockedAt: null,
  blockedVia: null,
};

/**
 * Whether signing in and making a personal API key are off for the person: a
 * membership they still have is blocked. Ask with their user row locked. The
 * password sign-in closed passwords leave open does not ask.
 */
export async function signInBlocked(
  db: Database,
  userId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: memberships.userId })
    .from(memberships)
    .where(
      and(
        eq(memberships.userId, userId),
        isNull(memberships.disabledAt),
        isNotNull(memberships.blockedAt),
      ),
    )
    .limit(1);
  return row !== undefined;
}
