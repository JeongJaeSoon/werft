import type { WorkspaceRole } from "@werft-ai/contracts";
import { type Principal, SessionServiceError } from "@werft-ai/platform";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { findPgError } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { memberships, users, workspaces } from "../schema.ts";

/**
 * The actor's user row, before any membership: accepting takes it in that
 * order, and an invite's invited_by key check would otherwise wait on it
 * while holding the membership. A share lock rather than a key share, so an
 * account disable either waits for this write or is seen by it — re-checked
 * after a membership lock wait, a joined user row is the old snapshot's.
 */
export async function lockActorAccount(tx: Database, userId: string) {
  await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, userId))
    .for("share");
}

export const liveMembership = (workspaceId: string, userId: string) =>
  and(
    eq(memberships.workspaceId, workspaceId),
    eq(memberships.userId, userId),
    isNull(memberships.disabledAt),
    isNull(users.disabledAt),
  );

/**
 * A live member's role as it stands under the share lock, so a demotion that
 * commits after the policy's decision either waits for this write or is seen.
 * `roleHolds` judges it.
 */
export async function lockedRole(
  tx: Database,
  workspaceId: string,
  userId: string,
): Promise<WorkspaceRole | null> {
  await lockActorAccount(tx, userId);
  const [row] = await tx
    .select({ role: memberships.role })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(liveMembership(workspaceId, userId))
    .limit(1)
    .for("share", { of: memberships });
  return (row?.role as WorkspaceRole | undefined) ?? null;
}

/**
 * Several people's user rows, then their memberships of `workspaceId`, each
 * in user_id order as a suspension and a role change take them, so a write
 * that reads the actor and the person it acts on queues behind those
 * instead of deadlocking them.
 */
export async function lockPeople(
  tx: Database,
  workspaceId: string,
  userIds: readonly string[],
) {
  const ids = [...new Set(userIds)];
  await tx
    .select({ id: users.id })
    .from(users)
    .where(inArray(users.id, ids))
    .orderBy(asc(users.id))
    .for("share");
  return tx
    .select({
      userId: memberships.userId,
      role: memberships.role,
      live: sql<boolean>`${memberships.disabledAt} is null and ${users.disabledAt} is null`,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        eq(memberships.workspaceId, workspaceId),
        inArray(memberships.userId, ids),
      ),
    )
    .orderBy(asc(memberships.userId))
    .for("share", { of: memberships });
}

// Authorization read the membership before this transaction opened. The share
// locks make an offboarding or a suspension that commits since then either
// wait for this write (and see what it wrote) or be seen here. Take them
// before any session row lock: user, membership, session.
export async function actorStillMember(
  tx: Database,
  principal: Principal,
): Promise<boolean> {
  const actor = principal.actor;
  if (!actor?.userId || !actor.workspaceId) return true;
  return (await lockedRole(tx, actor.workspaceId, actor.userId)) !== null;
}

/**
 * Whether `userId` is the primary owner of `workspaceId`, or of any workspace
 * when it is null. Ask with the person's rows locked: naming them holds those.
 */
export async function isPrimaryOwner(
  tx: Database,
  userId: string,
  workspaceId: string | null,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(
      and(
        eq(workspaces.primaryOwnerUserId, userId),
        workspaceId === null ? undefined : eq(workspaces.id, workspaceId),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * `isPrimaryOwner` of one workspace, held to the end of the transaction: a
 * transfer waits, so a write only the primary owner may make commits as theirs.
 */
export async function lockPrimaryOwner(
  tx: Database,
  workspaceId: string,
  userId: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ userId: workspaces.primaryOwnerUserId })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .for("share");
  return row?.userId === userId;
}

/**
 * Whether `userId` is the primary owner, the row held against every other
 * writer of the workspace's settings. Not a share lock, which two imports
 * would both hold and then both raise; nor the full one, which a receipt's
 * reference to the row would wait on.
 */
export async function holdWorkspaceSettings(
  tx: Database,
  workspaceId: string,
  userId: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ userId: workspaces.primaryOwnerUserId })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .for("no key update");
  return row?.userId === userId;
}

/** The person's role and whether they are the primary owner, nothing held. */
export async function readRole(
  db: Database,
  workspaceId: string,
  userId: string,
): Promise<{ role: WorkspaceRole | null; primaryOwner: boolean }> {
  const [row] = await db
    .select({
      role: memberships.role,
      primaryOwner: sql<boolean>`${workspaces.primaryOwnerUserId} IS NOT DISTINCT FROM ${memberships.userId}`,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
    .where(liveMembership(workspaceId, userId))
    .limit(1);
  return {
    role: (row?.role as WorkspaceRole | undefined) ?? null,
    primaryOwner: row?.primaryOwner === true,
  };
}

/**
 * Refuses a write the policy allowed to a primary owner who has since handed
 * the workspace over; the transaction rolls back.
 */
export async function holdPrimaryOwner(
  tx: Database,
  { workspaceId, userId }: { workspaceId: string; userId: string },
): Promise<void> {
  if (await lockPrimaryOwner(tx, workspaceId, userId)) return;
  throw new SessionServiceError(
    "FORBIDDEN",
    "Only the primary owner can change how people sign in",
    undefined,
    { reason_code: "role" },
  );
}

/** Names `userId` the workspace's primary owner; the receipt that made them admin is the record. */
export async function namePrimaryOwner(
  tx: Database,
  workspaceId: string,
  userId: string,
): Promise<void> {
  await tx
    .update(workspaces)
    .set({ primaryOwnerUserId: userId })
    .where(eq(workspaces.id, workspaceId));
}

// The constraint triggers that keep every workspace a live admin.
const KEEP_ADMIN = [
  "memberships_keep_admin_update",
  "memberships_keep_admin_delete",
  "users_keep_admin",
  "users_keep_admin_insert",
];

/** The commit was refused because a workspace would be left with no live admin. */
export function leftWithoutAdmin(error: unknown): boolean {
  return KEEP_ADMIN.includes(String(findPgError(error, "23514")?.constraint));
}
