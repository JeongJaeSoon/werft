import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  loginDirectories,
  loginProviders,
  unlinkedMembers,
} from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";

// Members whose company account came apart from them, and those whose address
// is held. Taken after the provider's accounts and ahead of what the owners
// were told.
//
// A held address is a state of the person, and nothing else is read for it:
// not whether the provider is on, followed or still there. Nothing ends it: an
// account they connect is theirs by its id, and says nothing of any other.

/** What is kept of an account that came apart, as a receipt nobody asked for. */
export type UnlinkedReceipt = {
  id: string;
  ownerId: string;
  requestId: null;
  operation: "unlink_company_account";
  targetRef: { user_id: string; workspace_id: string };
  status: "succeeded";
  result: Record<string, unknown>;
};

export type WriteUnlinkedReceipt = (
  tx: Database,
  receipt: UnlinkedReceipt,
) => Promise<unknown>;

/**
 * Keeps that no account is to be taken for these people's by their address
 * from now on: they connect it themselves.
 */
export async function holdAddress(
  tx: Database,
  userIds: string[],
  providerId: string,
): Promise<void> {
  if (userIds.length === 0) return;
  await tx
    .insert(unlinkedMembers)
    .values(
      [...new Set(userIds)]
        .sort()
        .map((userId) => ({ providerId, userId, addressHeld: true })),
    )
    .onConflictDoUpdate({
      target: [unlinkedMembers.providerId, unlinkedMembers.userId],
      set: { addressHeld: true },
      setWhere: eq(unlinkedMembers.addressHeld, false),
    });
}

/**
 * Keeps that no account of the provider's is the member's any more, that
 * their address is held, and a receipt: once until one is theirs again.
 */
export async function unlinked(
  tx: Database,
  { workspaceId, userId }: { workspaceId: string; userId: string },
  providerId: string,
  writeReceipt: WriteUnlinkedReceipt,
): Promise<void> {
  await holdAddress(tx, [userId], providerId);
  const first = await tx
    .update(unlinkedMembers)
    .set({ unlinkedAt: DB_NOW })
    .where(
      and(
        eq(unlinkedMembers.userId, userId),
        eq(unlinkedMembers.providerId, providerId),
        sql`${unlinkedMembers.unlinkedAt} IS NULL`,
      ),
    )
    .returning({ userId: unlinkedMembers.userId });
  if (first.length === 0) return;
  const [provider] = await tx
    .select({ name: loginProviders.displayName })
    .from(loginProviders)
    .where(eq(loginProviders.id, providerId));
  await writeReceipt(tx, {
    id: randomUUID(),
    ownerId: workspaceId,
    requestId: null,
    operation: "unlink_company_account",
    targetRef: { user_id: userId, workspace_id: workspaceId },
    status: "succeeded",
    result: {
      via: "login_provider",
      provider_id: providerId,
      provider_name: provider?.name,
    },
  });
}

/**
 * That everybody's account came apart at once, by what somebody did and has a
 * receipt of. They are in all along, so their addresses are not held until
 * they come back from being off.
 */
export async function unlinkedAtOnce(
  tx: Database,
  userIds: string[],
  providerId: string,
): Promise<void> {
  if (userIds.length === 0) return;
  await tx
    .insert(unlinkedMembers)
    .select(
      sql`SELECT ${providerId}::uuid, id::uuid, ${DB_NOW}, false
        FROM jsonb_array_elements_text(${JSON.stringify(userIds)}::jsonb) AS id`,
    )
    .onConflictDoUpdate({
      target: [unlinkedMembers.providerId, unlinkedMembers.userId],
      set: { unlinkedAt: DB_NOW },
      setWhere: sql`${unlinkedMembers.unlinkedAt} IS NULL`,
    });
}

/**
 * The provider by which the person's address is held; null when none is, and
 * an account may be taken for theirs by it.
 */
export async function addressHeldAt(
  db: Database,
  userId: string,
): Promise<string | null> {
  const [held] = await db
    .select({ id: unlinkedMembers.providerId })
    .from(unlinkedMembers)
    .innerJoin(
      loginProviders,
      eq(loginProviders.id, unlinkedMembers.providerId),
    )
    .where(
      and(
        eq(unlinkedMembers.userId, userId),
        eq(unlinkedMembers.addressHeld, true),
      ),
    )
    // One that is still there says more to whoever is told its name.
    .orderBy(
      sql`${loginProviders.deletedAt} IS NOT NULL`,
      asc(unlinkedMembers.providerId),
    )
    .limit(1);
  return held?.id ?? null;
}

/**
 * One of the provider's accounts is the member's again: that one, and no other
 * by it. A held address stays held.
 */
export async function linkedAgain(
  tx: Database,
  userId: string,
  providerId: string,
): Promise<void> {
  const theirs = eq(unlinkedMembers.userId, userId);
  await tx
    .update(unlinkedMembers)
    .set({ unlinkedAt: null })
    .where(
      and(
        theirs,
        eq(unlinkedMembers.providerId, providerId),
        eq(unlinkedMembers.addressHeld, true),
      ),
    );
  // What came apart with nothing held says no more of somebody who has one.
  await tx.delete(unlinkedMembers).where(
    and(
      theirs,
      eq(unlinkedMembers.addressHeld, false),
      sql`(${unlinkedMembers.providerId} = ${providerId}::uuid
        OR EXISTS (SELECT 1 FROM login_providers p
          WHERE p.id = ${unlinkedMembers.providerId}
            AND p.deleted_at IS NOT NULL))`,
    ),
  );
}

/**
 * By user id, the name of a provider none of whose accounts is theirs any
 * more. One that is not followed ends nobody's access, so it is left out.
 */
export async function unlinkedFrom(
  db: Database,
  userIds: string[],
): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const rows = await db
    .select({
      userId: unlinkedMembers.userId,
      name: loginProviders.displayName,
    })
    .from(unlinkedMembers)
    .innerJoin(
      loginProviders,
      eq(loginProviders.id, unlinkedMembers.providerId),
    )
    .innerJoin(
      loginDirectories,
      eq(loginDirectories.providerId, unlinkedMembers.providerId),
    )
    .where(
      and(
        inArray(unlinkedMembers.userId, userIds),
        isNotNull(unlinkedMembers.unlinkedAt),
        eq(loginProviders.enabled, true),
        notDeleted(loginProviders),
      ),
    )
    .orderBy(asc(loginProviders.id));
  return new Map(rows.map(({ userId, name }) => [userId, name]));
}
