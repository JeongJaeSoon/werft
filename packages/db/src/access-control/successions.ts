import { randomUUID } from "node:crypto";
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
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  loginDirectoryPeople,
  loginMethods,
  loginProviders,
  memberships,
  users,
} from "../schema.ts";
import { deletedBy, notDeleted } from "../soft-delete.ts";
import {
  idsOf,
  letBackIn,
  type SaidAccount,
  waysIn,
} from "./company-accounts.ts";
import { MEMBERSHIP_ON } from "./member-blocks.ts";
import { releaseSessionsOf } from "./members.ts";

// What an invite does about people who are off. Whoever signs in by the id of
// one of them, with the address that one still has, is them and has their
// account back. Anybody else starts with a new account, which takes the
// address, and the sign-in if it was somebody's. The account before is left as
// it was, its name, conversations, memory and sign-ins' ids with it.

/** Members who are off: who has the invite's address, and whose the sign-in is. */
export type Formers = { address: string | null; signIn: string | null };

/**
 * Whose the sign-in is by its id: who signs in with it, or was listed under it
 * while they were in and signs in by no other there.
 */
export async function ownerOfSignIn(
  db: Database,
  account: SaidAccount,
): Promise<string | null> {
  const { issuer, subject } = account;
  const [linked] = await db
    .select({ userId: loginMethods.userId })
    .from(loginMethods)
    .where(
      and(
        eq(loginMethods.kind, "oidc"),
        eq(loginMethods.issuer, issuer),
        eq(loginMethods.subject, subject),
        notDeleted(loginMethods),
      ),
    );
  if (linked) return linked.userId;
  const [listed] = await db
    .select({ userId: loginDirectoryPeople.userId })
    .from(loginDirectoryPeople)
    .innerJoin(
      loginProviders,
      eq(loginProviders.id, loginDirectoryPeople.providerId),
    )
    .where(
      and(
        eq(loginProviders.issuer, issuer),
        notDeleted(loginProviders),
        inArray(loginDirectoryPeople.externalId, idsOf(account)),
        isNotNull(loginDirectoryPeople.userId),
        eq(loginDirectoryPeople.linkedWhileOff, false),
        sql`NOT EXISTS (SELECT 1 FROM login_methods m
          WHERE m.user_id = ${loginDirectoryPeople.userId}
            AND m.issuer = ${issuer} AND m.deleted_at IS NULL)`,
      ),
    )
    .orderBy(
      sql`${loginDirectoryPeople.deletedAt} IS NOT NULL`,
      asc(loginDirectoryPeople.id),
    )
    .limit(1);
  return listed?.userId ?? null;
}

/**
 * Whether the person is in no workspace any more, as far as an owner of this
 * one may say: an account suspended in another is not theirs to settle. Ask
 * with the person's rows locked.
 */
export async function isOff(
  db: Database,
  userId: string,
  workspaceId: string,
): Promise<boolean> {
  return (
    (await db.$count(
      memberships,
      and(
        eq(memberships.userId, userId),
        isNull(memberships.disabledAt),
        or(
          ne(memberships.workspaceId, workspaceId),
          sql`NOT EXISTS (SELECT 1 FROM users u
            WHERE u.id = ${memberships.userId} AND u.disabled_at IS NOT NULL)`,
        ),
      ),
    )) === 0
  );
}

/**
 * Whether the sign-in is or was somebody's who is off now, and went to no new
 * account: with no invite it makes none.
 */
export async function signInOfOneOff(
  db: Database,
  account: SaidAccount,
): Promise<boolean> {
  const ids = idsOf(account);
  return (
    (await db.$count(
      loginMethods,
      and(
        eq(loginMethods.kind, "oidc"),
        eq(loginMethods.issuer, account.issuer),
        or(
          inArray(loginMethods.subject, ids),
          inArray(loginMethods.accountId, ids),
        ),
        or(
          isNull(loginMethods.deletedBy),
          eq(loginMethods.deletedBy, loginMethods.userId),
        ),
        sql`NOT EXISTS (SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id
          WHERE m.user_id = ${loginMethods.userId}
            AND m.disabled_at IS NULL AND u.disabled_at IS NULL)`,
      ),
    )) > 0
  );
}

/** Whether a new account took the person's address or a sign-in of theirs. */
export const isSucceeded = async (
  db: Database,
  userId: string,
): Promise<boolean> =>
  (await db.$count(
    users,
    and(eq(users.id, userId), isNotNull(users.succeededBy)),
  )) > 0;

/**
 * Turns the person on again as the invite says, to what was theirs; null where
 * their company says they are off. Ask with their rows locked.
 */
export async function reopen(
  tx: Database,
  person: { workspaceId: string; userId: string },
  role: string,
  insertSystemReceipt: Parameters<typeof letBackIn>[2],
): Promise<{ sessions_released: number } | null> {
  const { workspaceId, userId } = person;
  if ((await letBackIn(tx, person, insertSystemReceipt)) === "off") return null;
  await tx
    .insert(memberships)
    .values({ ...person, role })
    .onConflictDoUpdate({
      target: [memberships.workspaceId, memberships.userId],
      set: { role, ...MEMBERSHIP_ON },
    });
  await tx
    .update(users)
    .set({ disabledAt: null, disabledBy: null, succeededBy: null })
    .where(eq(users.id, userId));
  const { sessionsReleased } = await releaseSessionsOf(tx, userId, workspaceId);
  return { sessions_released: sessionsReleased };
}

/** The sign-in a person has now, made where they were only listed under it. */
export async function signedInBy(
  tx: Database,
  input: SaidAccount & {
    vouchedEmail: string | null;
    newLoginMethodId: string;
  },
  userId: string,
  returning: boolean,
): Promise<string> {
  const { issuer, subject, accountId, vouchedEmail } = input;
  const [theirs] = await tx
    .update(loginMethods)
    .set({ lastLoginAt: DB_NOW, ...(accountId && { accountId }) })
    .where(and(waysIn(userId, issuer), eq(loginMethods.subject, subject)))
    .returning({ id: loginMethods.id });
  if (theirs) return theirs.id;
  await tx.insert(loginMethods).values({
    id: input.newLoginMethodId,
    userId,
    kind: "oidc",
    issuer,
    subject,
    accountId,
    emailAtLink: vouchedEmail,
    lastLoginAt: DB_NOW,
    ...(returning && { confirmed: false }),
  });
  return input.newLoginMethodId;
}

/** Lets the address go, ahead of the new account that is to have it. */
export const giveAddress = (tx: Database, userId: string) =>
  tx
    .update(users)
    .set({
      formerEmail: sql`${users.email}`,
      email: sql`${users.id} || '@former.invalid'`,
    })
    .where(eq(users.id, userId));

/** Lets the sign-in go to the new account, and keeps whose it was. */
async function giveSignIn(
  tx: Database,
  from: string,
  account: SaidAccount,
  newUserId: string,
): Promise<void> {
  const gone = deletedBy(newUserId);
  const { issuer, subject, accountId } = account;
  const ids = idsOf(account);
  const closed = await tx
    .update(loginMethods)
    .set(gone)
    .where(
      and(
        waysIn(from, issuer),
        or(
          inArray(loginMethods.subject, ids),
          inArray(loginMethods.accountId, ids),
        ),
      ),
    )
    .returning({ id: loginMethods.id });
  if (closed.length > 0) return;
  // Known by the list alone, which goes on to the new account.
  await tx.insert(loginMethods).values({
    id: randomUUID(),
    userId: from,
    kind: "oidc",
    issuer,
    subject,
    accountId,
    confirmed: false,
    createdAt: DB_NOW,
    ...gone,
  });
}

/** Has accounts a provider lists looked at again for whose they are. */
const lookAgain = (tx: Database, which: SQL | undefined) =>
  tx
    .update(loginDirectoryPeople)
    .set({ userId: null, linkedWhileOff: false, offAs: null, acted: null })
    .where(and(isNotNull(loginDirectoryPeople.userId), which));

const listedAt = (account: SaidAccount) =>
  and(
    inArray(loginDirectoryPeople.externalId, idsOf(account)),
    sql`${loginDirectoryPeople.providerId} IN (
      SELECT p.id FROM login_providers p WHERE p.issuer = ${account.issuer})`,
  );

/**
 * Keeps whose place the new account took, ahead of its own sign-in. The
 * accounts a provider lists go with the address they have, and the one signed
 * in with now goes whatever it has.
 */
export async function succeed(
  tx: Database,
  formers: Formers,
  newUserId: string,
  account: SaidAccount | null,
): Promise<void> {
  const ids = [formers.address, formers.signIn].flatMap((id) => id ?? []);
  await tx
    .update(users)
    .set({ succeededBy: sql`coalesce(${users.succeededBy}, ${newUserId})` })
    .where(inArray(users.id, ids));
  if (formers.address !== null) {
    await giveListed(tx, formers.address, newUserId);
  }
  if (account === null) return;
  if (formers.signIn !== null) {
    await giveSignIn(tx, formers.signIn, account, newUserId);
  }
  await lookAgain(tx, listedAt(account));
}

/** Lets the accounts go that a provider lists with the address as theirs. */
async function giveListed(tx: Database, from: string, newUserId: string) {
  const which = and(
    eq(loginDirectoryPeople.userId, from),
    or(
      eq(loginDirectoryPeople.linkedWhileOff, true),
      and(
        isNull(loginDirectoryPeople.deletedAt),
        sql`(SELECT u.email FROM users u WHERE u.id = ${newUserId}::uuid)
          = ANY(${loginDirectoryPeople.addresses})`,
      ),
    ),
  );
  const known = await tx
    .select({
      issuer: loginProviders.issuer,
      subject: loginDirectoryPeople.externalId,
    })
    .from(loginDirectoryPeople)
    .innerJoin(
      loginProviders,
      eq(loginProviders.id, loginDirectoryPeople.providerId),
    )
    .where(and(which, eq(loginDirectoryPeople.linkedWhileOff, false)));
  for (const { issuer, subject } of known) {
    if (subject === null) continue;
    await giveSignIn(tx, from, { issuer, subject }, newUserId);
  }
  await lookAgain(tx, which);
}

/**
 * Lets the sign-in of somebody whose place the person took go to them too;
 * whether it did. Ask with the lock on the sign-in held, once it has shown to
 * be the person's.
 */
export async function passSignIn(
  tx: Database,
  account: SaidAccount,
  userId: string,
): Promise<boolean> {
  const owner = await ownerOfSignIn(tx, account);
  const theirs =
    owner !== null &&
    (await tx.$count(
      users,
      and(eq(users.id, owner), eq(users.succeededBy, userId)),
    )) > 0;
  if (!theirs) return false;
  await giveSignIn(tx, owner, account, userId);
  await lookAgain(tx, listedAt(account));
  return true;
}
