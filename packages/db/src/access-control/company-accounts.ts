import type { DirectoryKind } from "@werft-ai/contracts";
import { listedIdOf } from "@werft-ai/platform";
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
  unlinkedMembers,
  users,
  workspaces,
} from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import {
  addressHeldAt,
  type HeldBy,
  holdAddress,
  linkedAgain,
  unlinked,
  unlinkedAtOnce,
  type WriteUnlinkedReceipt,
} from "./unlinked-members.ts";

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

/** An account with the address, where none of the provider's is on with it. */
const atAddress = (address: string) =>
  sql`${address} = ANY(${loginDirectoryPeople.addresses})
    AND NOT EXISTS (
      SELECT 1 FROM login_directory_people o
      WHERE o.provider_id = ${loginDirectoryPeople.providerId}
        AND o.active AND ${address} = ANY(o.addresses))`;

/**
 * `companyAccountOff` of whom an invite is for. One that was deleted says
 * nothing of who has the address now.
 */
export async function inviteeOff(
  db: Database,
  { address, memberId }: { address: string; memberId?: string | undefined },
): Promise<boolean> {
  const off = await accountsOff(
    db,
    or(
      and(isNull(loginDirectoryPeople.deletedAt), atAddress(address)),
      memberId === undefined
        ? undefined
        : eq(loginDirectoryPeople.userId, memberId),
    ),
  ).limit(1);
  return off.length > 0;
}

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
      address === undefined ? undefined : atAddress(address),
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

/**
 * Whether the account (a row of `login_directory_people`) shows to be another
 * person's than `userId`: they sign in with it or did before they removed it,
 * or it has an address of theirs.
 */
const ofAnother = (account: SQL, userId: SQL) => sql`(
  EXISTS (
    SELECT 1 FROM login_methods m
    JOIN login_providers mp ON mp.issuer = m.issuer
    WHERE mp.id = ${account}.provider_id AND m.kind = 'oidc'
      AND m.user_id <> ${userId} AND m.deleted_by IS DISTINCT FROM ${userId}
      AND ${account}.external_id IN (m.subject, m.account_id))
  OR EXISTS (
    SELECT 1 FROM users o
    WHERE o.id <> ${userId} AND o.email = ANY(${account}.addresses)))`;

/**
 * Whether somebody else signs in with the account, or did before they removed
 * it, by either id a sign-in with it says or the provider's list has. One that
 * went on to the person, as they took an invite, is theirs.
 */
export const signedInByAnother = async (
  db: Database,
  { issuer, ids }: { issuer: string; ids: (string | null | undefined)[] },
  userId: string,
): Promise<boolean> => {
  const known = ids.flatMap((id) => id ?? []);
  return (
    known.length > 0 &&
    (await db.$count(
      loginMethods,
      and(
        eq(loginMethods.kind, "oidc"),
        eq(loginMethods.issuer, issuer),
        ne(loginMethods.userId, userId),
        sql`${loginMethods.deletedBy} IS DISTINCT FROM ${userId}`,
        or(
          inArray(loginMethods.subject, known),
          inArray(loginMethods.accountId, known),
        ),
      ),
    )) > 0
  );
};

// Whether one account has the person's address now, is on at a provider where
// they have none that is, and shows to be nobody else's: the company went on
// to another account of theirs, and the one before says no more of them.
const hasAnotherOn = (userId: SQL, providerId: SQL) => sql`(
  SELECT count(*) = 1
  FROM login_directory_people n JOIN users u ON u.id = ${userId}
  WHERE n.provider_id = ${providerId} AND n.user_id IS NULL
    AND n.deleted_at IS NULL AND n.active AND u.email = ANY(n.addresses)
    AND NOT ${ofAnother(sql`n`, sql`u.id`)}
    AND NOT EXISTS (
      SELECT 1 FROM login_directory_people h
      WHERE h.provider_id = n.provider_id AND h.user_id = u.id
        AND h.deleted_at IS NULL AND h.active))`;

/** The person's accounts that are off and keep `letBackIn` from them. */
const keptOff = (db: Database, userIds: string[]) =>
  accountsOff(
    db,
    and(
      inArray(loginDirectoryPeople.userId, userIds),
      sql`NOT ${hasAnotherOn(
        sql`${loginDirectoryPeople.userId}`,
        sql`${loginDirectoryPeople.providerId}`,
      )}`,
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
 * The accounts listed with the address of one of these people that are not
 * known to be theirs: nobody's, or found by the address alone while they were
 * off. Those of a provider that is followed no more count too.
 */
export const unprovenOf = (db: Database, userIds: string[], more?: SQL) =>
  db
    .selectDistinct({
      userId: users.id,
      providerId: loginDirectoryPeople.providerId,
      /** Theirs there is known, and has the address too. */
      whole: sql<boolean>`EXISTS (SELECT 1 FROM login_directory_people w
        WHERE w.provider_id = ${loginDirectoryPeople.providerId}
          AND w.user_id = ${users.id}
          AND ${isWhole(sql`w`, sql`w.user_id`)})`,
    })
    .from(loginDirectoryPeople)
    .innerJoin(
      users,
      sql`${users.email} = ANY(${loginDirectoryPeople.addresses})`,
    )
    .where(
      and(
        inArray(users.id, userIds),
        isNull(loginDirectoryPeople.deletedAt),
        or(
          isNull(loginDirectoryPeople.userId),
          and(
            eq(loginDirectoryPeople.userId, users.id),
            eq(loginDirectoryPeople.linkedWhileOff, true),
          ),
        ),
        more,
      ),
    )
    .orderBy(asc(loginDirectoryPeople.providerId));

/** Those of the people who have such an account, not known to be off. */
export async function newAccountsOf(
  db: Database,
  userIds: string[],
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const on = sql`${loginDirectoryPeople.active} IS DISTINCT FROM false`;
  const rows = await unprovenOf(db, userIds, on);
  return new Set(rows.map(({ userId }) => userId));
}

// Whether a row of `login_directory_people` is an account known to be the
// person's that is not off and has the address they have here.
const isWhole = (row: SQL, userId: SQL) => sql`(
  ${row}.deleted_at IS NULL AND NOT ${row}.linked_while_off
  AND ${row}.active IS DISTINCT FROM false
  AND EXISTS (SELECT 1 FROM users wu
    WHERE wu.id = ${userId} AND wu.email = ANY(${row}.addresses)))`;

/**
 * As the person comes back, whichever way: their address is held at each
 * provider that had an account of theirs and has no whole one now, or has one
 * with the address that is not known to be theirs. Every write that lets
 * somebody back in calls it. It locks none of the provider's accounts.
 */
export async function holdAsTheyReturn(
  tx: Database,
  userId: string,
): Promise<void> {
  const relate = await tx
    .selectDistinct({ id: loginDirectoryPeople.providerId })
    .from(loginDirectoryPeople)
    .where(
      and(
        eq(loginDirectoryPeople.userId, userId),
        sql`NOT EXISTS (SELECT 1 FROM login_directory_people w
          WHERE w.provider_id = ${loginDirectoryPeople.providerId}
            AND w.user_id = ${userId}::uuid
            AND ${isWhole(sql`w`, sql`${userId}::uuid`)})`,
      ),
    );
  const came = await tx
    .select({ id: unlinkedMembers.providerId })
    .from(unlinkedMembers)
    .where(eq(unlinkedMembers.userId, userId));
  const unproven = await unprovenOf(tx, [userId]);
  const at = new Set([
    ...[...relate, ...came].map(({ id }) => id),
    ...unproven
      .filter(({ whole }) => !whole)
      .map(({ providerId }) => providerId),
  ]);
  for (const id of [...at].sort()) await holdAddress(tx, [userId], id);
}

/**
 * Whose address the provider's list alone may keep an account from being taken
 * by, so that it is to be held before the list is forgotten: whose account
 * there is not one known to be theirs that is not off and has the address, and,
 * while it is followed, whose address an account there has that is not theirs.
 * Whether they are in, and their role, do not matter.
 */
export async function keptByList(
  db: Database,
  providerId: string,
): Promise<string[]> {
  const at = eq(loginDirectoryPeople.providerId, providerId);
  const apart = await db
    .select({ userId: users.id })
    .from(loginDirectoryPeople)
    .innerJoin(users, eq(users.id, loginDirectoryPeople.userId))
    .where(at)
    .groupBy(users.id)
    .having(
      sql`NOT bool_and(${isWhole(
        sql`login_directory_people`,
        sql`login_directory_people.user_id`,
      )})`,
    );
  const shared = await db
    .select({
      userId: users.id,
      of: loginDirectoryPeople.userId,
      id: loginDirectoryPeople.id,
      providerId: loginDirectoryPeople.providerId,
      issuer: loginProviders.issuer,
      externalId: loginDirectoryPeople.externalId,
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
    .innerJoin(
      users,
      sql`${users.email} = ANY(${loginDirectoryPeople.addresses})`,
    )
    .where(
      and(
        at,
        eq(loginProviders.enabled, true),
        or(
          // Another member's is known by its id, off or deleted as well.
          ne(loginDirectoryPeople.userId, users.id),
          and(
            isNull(loginDirectoryPeople.userId),
            isNull(loginDirectoryPeople.deletedAt),
            // One that is off signs nobody in while theirs is on.
            sql`NOT (${loginDirectoryPeople.active} IS FALSE AND EXISTS (
              SELECT 1 FROM login_directory_people w
              WHERE w.provider_id = ${loginDirectoryPeople.providerId}
                AND w.user_id = ${users.id} AND w.active))`,
          ),
        ),
      ),
    );
  const kept = new Set(apart.map(({ userId }) => userId));
  for (const { userId, of, ...account } of shared) {
    if (kept.has(userId)) continue;
    if (of !== null || (await listedAsAnother(db, account, userId))) {
      kept.add(userId);
    }
  }
  return [...kept].sort();
}

/**
 * Forgets the list of a provider that is deleted, and keeps what it was to
 * each member: that they had an account there, which holds their address once
 * they are off and come back. It was turned off first, which held the rest.
 */
export async function forgetList(
  tx: Database,
  providerId: string,
): Promise<void> {
  const had = await tx
    .selectDistinct({ userId: loginDirectoryPeople.userId })
    .from(loginDirectoryPeople)
    .where(eq(loginDirectoryPeople.providerId, providerId));
  await unlinkedAtOnce(
    tx,
    had.flatMap(({ userId }) => userId ?? []).sort(),
    providerId,
  );
  await tx
    .delete(loginDirectoryPeople)
    .where(eq(loginDirectoryPeople.providerId, providerId));
}

/**
 * `holdAsTheyReturn`, where the person's accounts are held too: one found by
 * their address alone while they were off is let go, and whoever is left with
 * none that is on, where they had one or there is one with their address, is
 * `unlinked`. Ask with their rows held.
 */
export async function keepUnprovenApart(
  tx: Database,
  person: { workspaceId: string; userId: string },
  writeReceipt: WriteUnlinkedReceipt,
): Promise<void> {
  const { userId } = person;
  await holdAsTheyReturn(tx, userId);
  const theirs = eq(loginDirectoryPeople.userId, userId);
  const had = await tx
    .selectDistinct({ id: loginDirectoryPeople.providerId })
    .from(loginDirectoryPeople)
    .where(theirs);
  const unproven = (await unprovenOf(tx, [userId])).map(
    ({ providerId }) => providerId,
  );
  await tx
    .update(loginDirectoryPeople)
    .set({
      userId: null,
      linkedWhileOff: false,
      acted: sql`${loginDirectoryPeople.active}`,
    })
    .where(and(theirs, eq(loginDirectoryPeople.linkedWhileOff, true)));
  const providers = new Set([...had.map(({ id }) => id), ...unproven]);
  for (const id of [...providers].sort()) {
    const left = await tx.$count(
      loginDirectoryPeople,
      and(
        theirs,
        eq(loginDirectoryPeople.providerId, id),
        isNull(loginDirectoryPeople.deletedAt),
        sql`${loginDirectoryPeople.active} IS DISTINCT FROM false`,
      ),
    );
    if (left === 0) await unlinked(tx, person, id, writeReceipt);
  }
}

/**
 * Asked as somebody turns the person on: `off` while a provider says they are
 * off. Otherwise they come back to the accounts that were theirs, and to no
 * other (`keepUnprovenApart`). Ask with the person's rows held.
 */
export async function letBackIn(
  tx: Database,
  person: { workspaceId: string; userId: string },
  writeReceipt: WriteUnlinkedReceipt,
): Promise<"off" | "back"> {
  const { userId } = person;
  const theirs = eq(loginDirectoryPeople.userId, userId);
  // Ahead of the accounts, as every change of them takes the two.
  await tx
    .select({ id: loginProviders.id })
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
  if ((await keptOff(tx, [userId]).limit(1)).length > 0) return "off";
  await keepUnprovenApart(tx, person, writeReceipt);
  // An owner says it is them, whatever became of the account's name.
  await tx.update(loginDirectoryPeople).set({ offAs: null }).where(theirs);
  // Whoever turned them on knew them: that one was deleted before says nothing
  // more. It stays known by its id, as it may be made anew under it.
  await tx
    .update(loginDirectoryPeople)
    .set({ active: null, acted: null })
    .where(and(theirs, isNotNull(loginDirectoryPeople.deletedAt)));
  await addressSettled(tx, userId);
  return "back";
}

/** The person's live sign-ins at a provider. */
export const waysIn = (userId: string, issuer: string) =>
  and(
    eq(loginMethods.userId, userId),
    eq(loginMethods.kind, "oidc"),
    eq(loginMethods.issuer, issuer),
    notDeleted(loginMethods),
  );

/**
 * The person connected the account themselves, signed in another way. It alone
 * is theirs by that: the one listed under an id the sign-in says, or, where a
 * service lists it under another, with the address the service vouches for as
 * the account's. What else has their address stays apart as it was.
 */
export async function connected(
  tx: Database,
  {
    issuer,
    subject,
    accountId,
    vouchedEmail,
  }: SaidAccount & { vouchedEmail: string | null },
  userId: string,
): Promise<void> {
  const [followed] = await tx
    .select({ id: loginProviders.id, kind: loginDirectories.kind })
    .from(loginProviders)
    .leftJoin(
      loginDirectories,
      eq(loginDirectories.providerId, loginProviders.id),
    )
    .where(and(eq(loginProviders.issuer, issuer), notDeleted(loginProviders)));
  if (!followed) return;
  const at = eq(loginDirectoryPeople.providerId, followed.id);
  const byId = inArray(
    loginDirectoryPeople.externalId,
    accountId ? [subject, accountId] : [subject],
  );
  // The list says whose it is: looked at again once its id signs them in.
  await tx
    .update(loginDirectoryPeople)
    .set({ acted: null })
    .where(and(at, byId, eq(loginDirectoryPeople.active, true)));
  if (await tx.$count(loginDirectoryPeople, and(at, byId))) return;
  // Such a service has one id for both, so it is not on the list.
  if (accountId || followed.kind === "google" || vouchedEmail === null) return;
  const live = and(
    at,
    isNull(loginDirectoryPeople.deletedAt),
    sql`${loginDirectoryPeople.active} IS DISTINCT FROM false`,
  );
  const listedSo = await tx
    .select({
      id: loginDirectoryPeople.id,
      userId: loginDirectoryPeople.userId,
      externalId: loginDirectoryPeople.externalId,
    })
    .from(loginDirectoryPeople)
    .where(
      and(live, sql`${vouchedEmail} = ANY(${loginDirectoryPeople.addresses})`),
    )
    .orderBy(asc(loginDirectoryPeople.id))
    .for("update");
  const [one] = listedSo;
  if (
    one === undefined ||
    listedSo.length > 1 ||
    one.userId !== null ||
    (await signedInByAnother(tx, { issuer, ids: [one.externalId] }, userId))
  ) {
    return;
  }
  const theirs = and(at, eq(loginDirectoryPeople.userId, userId));
  if (await tx.$count(loginDirectoryPeople, and(live, theirs))) return;
  await tx
    .update(loginDirectoryPeople)
    .set({ userId: null, acted: sql`${loginDirectoryPeople.active}` })
    .where(theirs);
  await tx
    .update(loginDirectoryPeople)
    .set({ userId, offAs: null, linkedWhileOff: false })
    .where(eq(loginDirectoryPeople.id, one.id));
  await linkedAgain(tx, userId, followed.id);
}

/**
 * The provider whose account of theirs went off and is on again, with nothing
 * to say that it is still theirs: it has another address (`renamed`), or no id
 * then or now (`unnumbered`). Null when none is.
 */
export async function onAsAnother(
  db: Database,
  userId: string,
): Promise<{ providerId: string; as: "renamed" | "unnumbered" } | null> {
  const [account] = await db
    .select({
      providerId: loginDirectoryPeople.providerId,
      offAs: loginDirectoryPeople.offAs,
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
        eq(loginDirectoryPeople.userId, userId),
        eq(loginDirectoryPeople.active, true),
        isNotNull(loginDirectoryPeople.offAs),
        directoryActs,
      ),
    )
    .orderBy(asc(loginDirectoryPeople.providerId))
    .limit(1);
  return account
    ? {
        providerId: account.providerId,
        as: account.offAs?.length === 0 ? "unnumbered" : "renamed",
      }
    : null;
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
 * be taken for theirs: they have another id there, or none, or their account
 * there was deleted, or their address is held, by any provider. SCIM's ids are
 * compared with one another only, as a service may sign people in by others;
 * Google has one id for both.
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
      linkedWhileOff: loginDirectoryPeople.linkedWhileOff,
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
        listedIdOf(account.issuer, externalId) === null ||
        externalId !== account.externalId,
    )
  ) {
    return true;
  }
  if (
    // One made anew under the id of theirs is known by that.
    held.every(({ linkedWhileOff }) => linkedWhileOff) &&
    (await addressHeldAt(tx, userId)) !== null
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
 * By what a member's address is no longer known to be theirs: it is held,
 * whatever became of the provider since, or a followed provider says that an
 * account of theirs there was deleted or has another address, or that another
 * one has it (`listedAsAnother`). Null when nothing says so. The list and a
 * sign-in at any provider go by this.
 */
export async function addressGivenAway(
  db: Database,
  who: { address: string; userId: string },
): Promise<HeldBy | null> {
  // The lists first: one forgotten between the two reads has held the address.
  const providerId = await givenAwayByList(db, who);
  const held = await addressHeldAt(db, who.userId);
  if (held?.providerId) return held;
  return providerId === null ? held : { providerId };
}

async function givenAwayByList(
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
      linkedWhileOff: loginDirectoryPeople.linkedWhileOff,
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
    ({ deletedAt, hasAddress, linkedWhileOff }) =>
      deletedAt !== null || !hasAddress || linkedWhileOff,
  );
  if (gone) return gone.providerId;
  for (const account of accounts) {
    if (account.userId !== null) continue;
    // One that is off signs nobody in while theirs, with the address, is on
    // (`keptByList` goes by the same).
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

/** What a sign-in says of the account: by either id a list may have it. */
export type SaidAccount = {
  issuer: string;
  subject: string;
  accountId?: string | null | undefined;
};

export const idsOf = ({ subject, accountId }: SaidAccount) =>
  accountId ? [subject, accountId] : [subject];

const listedAs = async (
  db: Database,
  account: SaidAccount,
  whose: SQL | undefined,
): Promise<boolean> =>
  (
    await db
      .select({ id: loginDirectoryPeople.id })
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
          eq(loginProviders.issuer, account.issuer),
          inArray(loginDirectoryPeople.externalId, idsOf(account)),
          whose,
        ),
      )
      .limit(1)
  ).length > 0;

/**
 * Whether the followed provider's list has the account as a member's, so that
 * whoever signs in with it is nobody new. It says nothing of who it is, or
 * whether they are in: neither may tell in the answer. Ask with the lock on
 * the address held, as the list takes it ahead of saying whose an account is.
 */
export const listedAsMember = (
  db: Database,
  account: SaidAccount,
): Promise<boolean> =>
  listedAs(db, account, isNotNull(loginDirectoryPeople.userId));

/** `listedAsMember`, of members who are in alone. */
export const listedAsOneIn = (
  db: Database,
  account: SaidAccount,
): Promise<boolean> =>
  listedAs(
    db,
    account,
    sql`EXISTS (SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.user_id = ${loginDirectoryPeople.userId}
        AND m.disabled_at IS NULL AND u.disabled_at IS NULL)`,
  );

/** Whether a followed provider says the very account signed in with is off. */
export const listedOff = (
  db: Database,
  account: SaidAccount,
): Promise<boolean> =>
  listedAs(
    db,
    account,
    and(
      eq(loginDirectoryPeople.active, false),
      isNull(loginDirectoryPeople.deletedAt),
      directoryActs,
    ),
  );

/**
 * Whether somebody who signs in with a person's address and no link yet is not
 * to be taken for them. Always false where no provider was ever followed.
 */
export async function signsInAsAnother(
  db: Database,
  {
    issuer,
    subject,
    accountId,
    address,
    userId,
  }: SaidAccount & { address: string; userId: string },
): Promise<boolean> {
  const [provider] = await db
    .select({ id: loginProviders.id, kind: loginDirectories.kind })
    .from(loginProviders)
    .leftJoin(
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
  const theirs = provider
    ? await db
        .select({ externalId: loginDirectoryPeople.externalId })
        .from(loginDirectoryPeople)
        .where(
          and(
            eq(loginDirectoryPeople.providerId, provider.id),
            eq(loginDirectoryPeople.userId, userId),
            eq(loginDirectoryPeople.linkedWhileOff, false),
          ),
        )
    : [];
  const knownById = theirs.some(({ externalId }) => externalId === subject);
  if (provider && provider.kind !== null) {
    const ids = [subject, accountId];
    if (await signedInByAnother(db, { issuer, ids }, userId)) return true;
    const anothers = ne(loginDirectoryPeople.userId, userId);
    if (await listedAs(db, { issuer, subject, accountId }, anothers)) {
      return true;
    }
    if (knownById) return false;
    if (provider.kind === "google" && theirs.length > 0) return true;
    const others = await db.$count(
      loginMethods,
      and(waysIn(userId, issuer), ne(loginMethods.subject, subject)),
    );
    if (others > 0) return true;
  }
  // The ids a list gave stay its once it is followed no more.
  if (knownById) return false;
  return (await addressGivenAway(db, { address, userId })) !== null;
}
