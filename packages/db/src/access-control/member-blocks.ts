import type { LiveMembership, MembershipRole } from "@werft-ai/platform";
import { and, asc, eq, isNotNull, isNull, type SQL, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { memberships, passwordResets } from "../schema.ts";

/** When both a membership and its account are off, the later of the two. */
export const DEPARTED_AT = sql`greatest("memberships"."disabled_at",
  (SELECT u.disabled_at FROM users u WHERE u.id = "memberships"."user_id"))`;

/**
 * Whether the person is a member who may sign in: neither disabled nor
 * blocked. Whoever is not is sent nothing to answer, and promised nothing.
 */
export const memberSignsIn = (workspaceId: SQL, userId: SQL) => sql`EXISTS (
  SELECT 1 FROM memberships sm
  WHERE sm.workspace_id = ${workspaceId} AND sm.user_id = ${userId}
    AND sm.disabled_at IS NULL AND sm.blocked_at IS NULL)`;

/** What `blocked_at` takes with it as a block ends. */
export const BLOCK_OFF = {
  blockedAt: null,
  blockedVia: null,
  endedByProviderId: null,
};

/** A membership turned on again. When it was last cut off is kept. */
export const MEMBERSHIP_ON = {
  disabledAt: null,
  disabledVia: null,
  ...BLOCK_OFF,
};

/**
 * Turned on again with a company account behind it, by the company's word or
 * as an owner takes a new one for theirs: whatever their role was, a member.
 */
export const BACK_AS_MEMBER = { ...MEMBERSHIP_ON, role: "member" };

/**
 * Ends the person's open password link, if any. Ask with their user row
 * locked, for share at least: whoever makes one takes it for update.
 */
export async function revokePasswordLinks(
  tx: Database,
  userId: string,
): Promise<void> {
  await tx
    .update(passwordResets)
    .set({ revokedAt: DB_NOW })
    .where(
      and(
        eq(passwordResets.userId, userId),
        isNull(passwordResets.usedAt),
        isNull(passwordResets.revokedAt),
      ),
    );
}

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

// One workspace per installation for now; with several the oldest membership
// wins so the choice is stable across logins.
export async function findLiveMembership(
  db: Database,
  userId: string,
): Promise<LiveMembership | null> {
  const [row] = await db
    .select({ workspaceId: memberships.workspaceId, role: memberships.role })
    .from(memberships)
    .where(and(eq(memberships.userId, userId), isNull(memberships.disabledAt)))
    .orderBy(asc(memberships.createdAt), asc(memberships.workspaceId))
    .limit(1);
  return row ? { ...row, role: row.role as MembershipRole } : null;
}

/** The membership a provider's sign-in lands on; none while they are blocked. */
export const landingOf = async (
  db: Database,
  userId: string,
): Promise<LiveMembership | null> =>
  (await signInBlocked(db, userId)) ? null : findLiveMembership(db, userId);
