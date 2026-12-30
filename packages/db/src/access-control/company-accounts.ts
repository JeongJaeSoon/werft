import type { DirectoryKind } from "@werft-ai/contracts";
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  heldAddressNotices,
  loginDirectories,
  loginDirectoryPeople,
  loginMethods,
  loginProviders,
  users,
  workspaces,
} from "../schema.ts";
import { deletedBy, notDeleted } from "../soft-delete.ts";

/** Of a directory joined to its provider: what it says changes access now. */
export const directoryActs = and(
  eq(loginProviders.enabled, true),
  notDeleted(loginProviders),
  isNotNull(loginDirectories.actsSince),
);

/** The accounts among `whose` that a provider says are off, while that counts. */
const accountsOff = (db: Database, whose: SQL | undefined) =>
  db
    .select({
      userId: loginDirectoryPeople.userId,
      id: loginProviders.id,
      name: loginProviders.displayName,
    })
    .from(loginDirectoryPeople)
    .innerJoin(
      loginDirectories,
      eq(loginDirectories.providerId, loginDirectoryPeople.providerId),
    )
    .innerJoin(
      loginProviders,
      eq(loginProviders.id, loginDirectoryPeople.providerId),
    )
    .where(and(eq(loginDirectoryPeople.active, false), directoryActs, whose));

/**
 * The provider that says the person's account with it is off; null when none
 * does. By an address it is any account that has it, unless another of the
 * provider's has it too and is on. A write asks with the person's user row
 * locked, or the lock on the address held.
 */
export async function companyAccountOff(
  db: Database,
  { userId, address }: { userId?: string | undefined; address?: string },
): Promise<{ id: string; name: string } | null> {
  const [provider] = await accountsOff(
    db,
    or(
      userId === undefined
        ? undefined
        : eq(loginDirectoryPeople.userId, userId),
      address === undefined
        ? undefined
        : sql`${address} = ANY(${loginDirectoryPeople.addresses})
            AND NOT EXISTS (
              SELECT 1 FROM login_directory_people o
              WHERE o.provider_id = ${loginDirectoryPeople.providerId}
                AND o.active AND ${address} = ANY(o.addresses))`,
    ),
  ).limit(1);
  return provider ? { id: provider.id, name: provider.name } : null;
}

/**
 * The workspace whoever signs in with the address joins with no invite: the
 * oldest, as an installation has one. Null when their company account is off.
 */
export async function workspaceToJoin(
  tx: Database,
  address: string,
): Promise<string | null> {
  if (await companyAccountOff(tx, { address })) return null;
  const [workspace] = await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .orderBy(asc(workspaces.createdAt), asc(workspaces.id))
    .limit(1);
  return workspace?.id ?? null;
}

// The one account with a person's address that is on at a provider where they
// have none that is: whoever turns them on again says that it is theirs.
const theirNewAccount = (userId: SQL, providerId: SQL) => sql`(
  SELECT CASE WHEN count(*) = 1 THEN min(n.id::text) END
  FROM login_directory_people n JOIN users u ON u.id = ${userId}
  WHERE n.provider_id = ${providerId} AND n.user_id IS NULL
    AND n.deleted_at IS NULL AND n.active AND u.email = ANY(n.addresses)
    AND NOT EXISTS (
      SELECT 1 FROM login_directory_people h
      WHERE h.provider_id = n.provider_id AND h.user_id = u.id
        AND h.deleted_at IS NULL AND h.active))`;

/** The person's accounts that are off and that no new one of theirs replaces. */
const keptOff = (db: Database, userIds: string[]) =>
  accountsOff(
    db,
    and(
      inArray(loginDirectoryPeople.userId, userIds),
      isNull(
        theirNewAccount(
          sql`${loginDirectoryPeople.userId}`,
          sql`${loginDirectoryPeople.providerId}`,
        ),
      ),
    ),
  );

/** By user id, the name of the provider that keeps `letBackIn` from it. */
export async function companyAccountsOff(
  db: Database,
  userIds: string[],
): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const rows = await keptOff(db, userIds);
  return new Map(
    rows.flatMap(({ userId, name }) =>
      userId === null ? [] : [[userId, name]],
    ),
  );
}

/**
 * Asked as somebody turns the person on: false while a provider says they are
 * off. Otherwise the account that has their address now is theirs from here
 * on, in place of the one before it. Ask with the person's rows held.
 */
export async function letBackIn(
  tx: Database,
  userId: string,
  by: string,
): Promise<boolean> {
  const theirs = eq(loginDirectoryPeople.userId, userId);
  // Ahead of the accounts, as every change of them takes the two.
  const providers = await tx
    .select({ id: loginProviders.id, issuer: loginProviders.issuer })
    .from(loginProviders)
    .where(
      inArray(
        loginProviders.id,
        tx.select({ id: loginDirectories.providerId }).from(loginDirectories),
      ),
    )
    .orderBy(asc(loginProviders.id))
    .for("share");
  // In the order a check of Google's takes them.
  await tx
    .select({ id: loginDirectoryPeople.id })
    .from(loginDirectoryPeople)
    .where(
      or(
        theirs,
        and(
          isNull(loginDirectoryPeople.userId),
          sql`(SELECT email FROM users WHERE id = ${userId}::uuid)
            = ANY(${loginDirectoryPeople.addresses})`,
        ),
      ),
    )
    .orderBy(asc(loginDirectoryPeople.id))
    .for("update");
  if ((await keptOff(tx, [userId]).limit(1)).length > 0) return false;
  for (const { id, issuer } of providers) {
    const [account] = await tx
      .select()
      .from(loginDirectoryPeople)
      .where(
        and(
          eq(loginDirectoryPeople.providerId, id),
          sql`${loginDirectoryPeople.id}::text = ${theirNewAccount(sql`${userId}::uuid`, sql`${id}::uuid`)}`,
        ),
      );
    if (account === undefined) continue;
    await tx
      .update(loginDirectoryPeople)
      .set({ userId: null, acted: sql`${loginDirectoryPeople.active}` })
      .where(and(theirs, eq(loginDirectoryPeople.providerId, id)));
    await tx
      .update(loginDirectoryPeople)
      .set({ userId, acted: true })
      .where(eq(loginDirectoryPeople.id, account.id));
    // Whoever signed in as the one before does no more. The next to come with
    // the address, by the provider's word, is joined: SCIM does not say which
    // id its new account signs in by.
    await tx
      .update(loginMethods)
      .set(deletedBy(by))
      .where(
        and(
          eq(loginMethods.userId, userId),
          eq(loginMethods.kind, "oidc"),
          eq(loginMethods.issuer, issuer),
          account.externalId === null
            ? undefined
            : ne(loginMethods.subject, account.externalId),
          notDeleted(loginMethods),
        ),
      );
  }
  // Whoever turned them on knew them: one deleted before says nothing more,
  // unless it is still open which of the provider's has their address now.
  await tx
    .update(loginDirectoryPeople)
    .set({ userId: null, acted: sql`${loginDirectoryPeople.active}` })
    .where(
      and(
        theirs,
        isNotNull(loginDirectoryPeople.deletedAt),
        sql`NOT EXISTS (
          SELECT 1 FROM login_directory_people n
          JOIN login_directories d ON d.provider_id = n.provider_id
          JOIN users u ON u.id = ${userId}::uuid
          WHERE n.provider_id = ${loginDirectoryPeople.providerId}
            AND n.user_id IS NULL AND n.deleted_at IS NULL
            AND u.email = ANY(n.addresses))`,
      ),
    );
  await addressSettled(tx, userId);
  return true;
}

/** The next account with the member's address is news to the owners again. */
export const addressSettled = (tx: Database, userId: string) =>
  tx.delete(heldAddressNotices).where(eq(heldAddressNotices.userId, userId));

async function kindOf(
  db: Database,
  providerId: string,
): Promise<DirectoryKind | undefined> {
  const [directory] = await db
    .select({ kind: loginDirectories.kind })
    .from(loginDirectories)
    .where(eq(loginDirectories.providerId, providerId));
  return directory?.kind;
}

/**
 * Whether an account the provider's list has with a person's address is not to
 * be taken for theirs: they have another id there, or their account there was
 * deleted. SCIM's ids are compared with one another only, as a service may sign
 * people in by others; Google has one id for both.
 */
export async function listedAsAnother(
  tx: Database,
  account: {
    id: string;
    providerId: string;
    issuer: string;
    externalId: string | null;
  },
  userId: string,
): Promise<boolean> {
  const held = await tx
    .select({
      externalId: loginDirectoryPeople.externalId,
      deletedAt: loginDirectoryPeople.deletedAt,
    })
    .from(loginDirectoryPeople)
    .where(
      and(
        eq(loginDirectoryPeople.providerId, account.providerId),
        eq(loginDirectoryPeople.userId, userId),
        ne(loginDirectoryPeople.id, account.id),
      ),
    );
  if (
    held.some(
      ({ externalId, deletedAt }) =>
        deletedAt === null ||
        externalId === null ||
        externalId !== account.externalId,
    )
  ) {
    return true;
  }
  if (
    account.externalId === null ||
    (await kindOf(tx, account.providerId)) !== "google"
  ) {
    return false;
  }
  const signedInAs = await tx.$count(
    loginMethods,
    and(
      eq(loginMethods.userId, userId),
      eq(loginMethods.kind, "oidc"),
      eq(loginMethods.issuer, account.issuer),
      ne(loginMethods.subject, account.externalId),
      notDeleted(loginMethods),
    ),
  );
  return signedInAs > 0;
}

/**
 * The followed provider by whose word a member's address is no longer known to
 * be theirs: an account of theirs there was deleted or has another address, or
 * another one has it (`listedAsAnother`). Null when none says so. The list, a
 * sign-in at any provider and an invite all go by this.
 */
export async function addressGivenAway(
  db: Database,
  { address, userId }: { address: string; userId: string },
): Promise<string | null> {
  const accounts = await db
    .select({
      id: loginDirectoryPeople.id,
      providerId: loginDirectoryPeople.providerId,
      issuer: loginProviders.issuer,
      userId: loginDirectoryPeople.userId,
      externalId: loginDirectoryPeople.externalId,
      deletedAt: loginDirectoryPeople.deletedAt,
      active: loginDirectoryPeople.active,
      hasAddress: sql<boolean>`${address} = ANY(${loginDirectoryPeople.addresses})`,
    })
    .from(loginDirectoryPeople)
    .innerJoin(
      loginDirectories,
      eq(loginDirectories.providerId, loginDirectoryPeople.providerId),
    )
    .innerJoin(
      loginProviders,
      eq(loginProviders.id, loginDirectoryPeople.providerId),
    )
    .where(
      and(
        eq(loginProviders.enabled, true),
        notDeleted(loginProviders),
        or(
          eq(loginDirectoryPeople.userId, userId),
          and(
            isNull(loginDirectoryPeople.userId),
            isNull(loginDirectoryPeople.deletedAt),
            sql`${address} = ANY(${loginDirectoryPeople.addresses})`,
          ),
        ),
      ),
    )
    .orderBy(asc(loginDirectoryPeople.providerId));
  const theirs = accounts.filter((account) => account.userId === userId);
  const gone = theirs.find(
    ({ deletedAt, hasAddress }) => deletedAt !== null || !hasAddress,
  );
  if (gone) return gone.providerId;
  for (const account of accounts) {
    if (account.userId !== null) continue;
    // One that is off signs nobody in while theirs, with the address, is on.
    const idle =
      account.active === false &&
      theirs.some(
        ({ providerId, active }) => providerId === account.providerId && active,
      );
    if (!idle && (await listedAsAnother(db, account, userId))) {
      return account.providerId;
    }
  }
  return null;
}

/**
 * Whether somebody who signs in with a person's address and no link yet is not
 * to be taken for them. Always false where no provider is followed.
 */
export async function signsInAsAnother(
  db: Database,
  {
    issuer,
    subject,
    address,
    userId,
  }: { issuer: string; subject: string; address: string; userId: string },
): Promise<boolean> {
  const [followed] = await db
    .select({ id: loginProviders.id, kind: loginDirectories.kind })
    .from(loginProviders)
    .innerJoin(
      loginDirectories,
      eq(loginDirectories.providerId, loginProviders.id),
    )
    .where(
      and(
        eq(loginProviders.issuer, issuer),
        eq(loginProviders.enabled, true),
        notDeleted(loginProviders),
      ),
    );
  if (followed) {
    const theirs = await db
      .select({ externalId: loginDirectoryPeople.externalId })
      .from(loginDirectoryPeople)
      .where(
        and(
          eq(loginDirectoryPeople.providerId, followed.id),
          eq(loginDirectoryPeople.userId, userId),
        ),
      );
    if (theirs.some(({ externalId }) => externalId === subject)) return false;
    if (followed.kind === "google" && theirs.length > 0) return true;
    const others = await db.$count(
      loginMethods,
      and(
        eq(loginMethods.userId, userId),
        eq(loginMethods.kind, "oidc"),
        eq(loginMethods.issuer, issuer),
        ne(loginMethods.subject, subject),
        notDeleted(loginMethods),
      ),
    );
    if (others > 0) return true;
  }
  return (await addressGivenAway(db, { address, userId })) !== null;
}

/**
 * Whose account here an address stays with while a provider no longer says it
 * is theirs: whoever has it now cannot come in by it. Null otherwise.
 */
export async function addressStays(
  db: Database,
  address: string,
): Promise<{ name: string } | null> {
  const [holder] = await db
    .select({ userId: users.id, name: users.displayName })
    .from(users)
    .where(eq(users.email, address));
  return holder &&
    (await addressGivenAway(db, { address, userId: holder.userId })) !== null
    ? { name: holder.name }
    : null;
}
