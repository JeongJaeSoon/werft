import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  loginDirectories,
  loginProviders,
  unlinkedMembers,
} from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";

// Members whose company account came apart from them. Taken after the
// provider's accounts and ahead of what the owners were told.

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
 * Keeps that no account of the provider's is the member's any more, and a
 * receipt of it: once until one is again. With `addressHeld`, that one there
 * has their address and only they can say it is theirs.
 */
export async function unlinked(
  tx: Database,
  { workspaceId, userId }: { workspaceId: string; userId: string },
  providerId: string,
  writeReceipt: WriteUnlinkedReceipt,
  addressHeld = false,
): Promise<void> {
  const first = await tx
    .insert(unlinkedMembers)
    .values({ providerId, userId, unlinkedAt: DB_NOW, addressHeld })
    .onConflictDoNothing()
    .returning({ userId: unlinkedMembers.userId });
  if (first.length === 0) {
    if (!addressHeld) return;
    await tx
      .update(unlinkedMembers)
      .set({ addressHeld })
      .where(
        and(
          eq(unlinkedMembers.userId, userId),
          eq(unlinkedMembers.providerId, providerId),
        ),
      );
    return;
  }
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

/** `unlinked` of everybody at once, by what somebody did and has a receipt of. */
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
    .onConflictDoNothing();
}

/** One of the provider's accounts is the member's again. */
export const linkedAgain = (tx: Database, userId: string, providerId: string) =>
  tx
    .delete(unlinkedMembers)
    .where(
      and(
        eq(unlinkedMembers.userId, userId),
        eq(unlinkedMembers.providerId, providerId),
      ),
    );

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
        eq(loginProviders.enabled, true),
        notDeleted(loginProviders),
      ),
    )
    .orderBy(asc(loginProviders.id));
  return new Map(rows.map(({ userId, name }) => [userId, name]));
}
