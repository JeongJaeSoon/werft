import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { union } from "drizzle-orm/pg-core";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  loginDirectories,
  loginProviders,
  memberships,
  unlinkedMembers,
} from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";

// Members whose company account came apart from them, and those whose address
// is held. Taken after the provider's accounts and ahead of what the owners
// were told.
//
// A held address is a state of the person, and nothing else is read for it:
// not whether the provider is on, followed or still there. Nothing ends it: an
// account they connect is theirs by its id, and says nothing of any other. So
// is that of whoever is in and was turned off once, with no row of it here.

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

/** In, and turned off once before: what was theirs then is known by its id alone. */
export const cameBack = sql`("memberships"."disabled_at" IS NULL
  AND "memberships"."cut_off_at" IS NOT NULL)`;
const isOrCameBack = sql`("memberships"."disabled_at" IS NOT NULL
  OR "memberships"."cut_off_at" IS NOT NULL)`;

/** Those of the people whose address is held, or is to be `once` they are in. */
export async function heldAmong(
  db: Database,
  userIds: string[],
  once?: "in",
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const held = db
    .select({ userId: unlinkedMembers.userId })
    .from(unlinkedMembers)
    .where(
      and(
        inArray(unlinkedMembers.userId, userIds),
        eq(unlinkedMembers.addressHeld, true),
      ),
    );
  const back = db
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(
      and(
        inArray(memberships.userId, userIds),
        once === "in" ? isOrCameBack : cameBack,
      ),
    );
  return new Set((await union(held, back)).map(({ userId }) => userId));
}

/** By what somebody's address is held: a provider, or that they came back. */
export type HeldBy = { providerId: string | null };

/**
 * By what the person's address is held; null when nothing holds it, and an
 * account may be taken for theirs by it.
 */
export async function addressHeldAt(
  db: Database,
  userId: string,
): Promise<HeldBy | null> {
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
  if (held) return { providerId: held.id };
  return (await heldAmong(db, [userId])).size > 0 ? { providerId: null } : null;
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
