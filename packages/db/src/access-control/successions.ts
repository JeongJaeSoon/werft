import { randomUUID } from "node:crypto";
import { FORMER_EMAIL_DOMAIN } from "@werft-ai/contracts";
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
import { rowsOf } from "../statement-rows.ts";
import { TxSignal } from "../tx-abort.ts";
import {
  idsOf,
  letBackIn,
  type SaidAccount,
  waysIn,
} from "./company-accounts.ts";
import { ACCOUNT_ON, MEMBERSHIP_ON } from "./member-blocks.ts";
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
 * one may say: an account suspended in another is not theirs to settle, and
 * one that never was in any is not off. Ask with the person's rows locked.
 */
export async function isOff(
  db: Database,
  userId: string,
  workspaceId: string,
): Promise<boolean> {
  const theirs = eq(memberships.userId, userId);
  const stillIn = and(
    theirs,
    isNull(memberships.disabledAt),
    or(
      ne(memberships.workspaceId, workspaceId),
      sql`NOT EXISTS (SELECT 1 FROM users u
        WHERE u.id = ${memberships.userId} AND u.disabled_at IS NOT NULL)`,
    ),
  );
  return (
    (await db.$count(memberships, stillIn)) === 0 &&
    (await db.$count(memberships, theirs)) > 0
  );
}

/** The people `from` selects, and whoever took the place of each since. */
const lineOf = (from: SQL) => sql`WITH RECURSIVE line(id) AS (
    ${from}
    UNION
    SELECT u.succeeded_by FROM users u JOIN line l ON u.id = l.id
    WHERE u.succeeded_by IS NOT NULL)`;

/**
 * Whether the sign-in is or was somebody's who is off now, or is off of those
 * who took their place: with no invite it makes no account.
 */
export async function signInOfOneOff(
  db: Database,
  account: SaidAccount,
): Promise<boolean> {
  const ids = sql`${sql.param(idsOf(account))}::text[]`;
  const off = await db.execute(sql`
    ${lineOf(sql`SELECT lm.user_id FROM login_methods lm
      WHERE lm.kind = 'oidc' AND lm.issuer = ${account.issuer}
        AND (lm.subject = ANY(${ids}) OR lm.account_id = ANY(${ids}))`)}
    SELECT 1 FROM line l
    WHERE NOT EXISTS (
      SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.user_id = l.id AND m.disabled_at IS NULL AND u.disabled_at IS NULL)
    LIMIT 1`);
  return rowsOf(off).length > 0;
}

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
    .set({ ...ACCOUNT_ON, succeededBy: null })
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

const addressTaken = new TxSignal("address_taken");

/**
 * Makes the account that is to have the address, which `former` lets go; false
 * where another has it, and then nothing is written.
 */
export async function startAccount(
  tx: Database,
  former: string | null,
  account: typeof users.$inferInsert,
): Promise<boolean> {
  return tx
    .transaction(async (step) => {
      if (former !== null) {
        await step
          .update(users)
          .set({
            formerEmail: sql`coalesce(${users.formerEmail}, ${users.email})`,
            email: sql`${users.id} || ${`@${FORMER_EMAIL_DOMAIN}`}`,
          })
          .where(eq(users.id, former));
      }
      const made = await step
        .insert(users)
        .values(account)
        .onConflictDoNothing({ target: users.email })
        .returning({ id: users.id });
      if (made.length === 0) throw addressTaken.abort();
      return true;
    })
    .catch((error: unknown) => {
      if (addressTaken.caught(error)) return false;
      throw error;
    });
}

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
  const thisOne = or(
    inArray(loginMethods.subject, ids),
    inArray(loginMethods.accountId, ids),
  );
  // What went to them from others before goes on with it.
  await tx
    .update(loginMethods)
    .set({ deletedBy: newUserId })
    .where(
      and(
        eq(loginMethods.issuer, issuer),
        thisOne,
        ne(loginMethods.userId, from),
        eq(loginMethods.deletedBy, from),
      ),
    );
  const closed = await tx
    .update(loginMethods)
    .set(gone)
    .where(and(waysIn(from, issuer), thisOne))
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
 * Whose the sign-in is that the person may have as the last to take their
 * place; null where it is nobody's, or not one of those.
 */
export async function signInLeftBy(
  db: Database,
  account: SaidAccount,
  userId: string,
): Promise<string | null> {
  const owner = await ownerOfSignIn(db, account);
  if (owner === null || owner === userId) return null;
  const last = await db.execute(sql`
    ${lineOf(sql`SELECT ${owner}::uuid`)}
    SELECT 1 FROM line l JOIN users u ON u.id = l.id
    WHERE u.id = ${userId}::uuid AND u.succeeded_by IS NULL`);
  return rowsOf(last).length > 0 ? owner : null;
}

/**
 * Lets the sign-in that `signInLeftBy` found go to the person. Ask with the
 * lock on the sign-in held, and once nothing else may refuse it.
 */
export async function passSignIn(
  tx: Database,
  from: string,
  account: SaidAccount,
  userId: string,
): Promise<void> {
  await giveSignIn(tx, from, account, userId);
  await lookAgain(tx, listedAt(account));
}

/** `passSignIn`, kept only where `enters` then signs them in. */
export async function signInPassed<T extends { outcome: string }>(
  tx: Database,
  from: string,
  account: SaidAccount,
  userId: string,
  enters: (tx: Database) => Promise<T>,
): Promise<T> {
  const refused = new TxSignal<T>("sign_in_refused");
  return tx
    .transaction(async (step) => {
      await passSignIn(step, from, account, userId);
      const entered = await enters(step);
      if (entered.outcome !== "signed_in") throw refused.abort(entered);
      return entered;
    })
    .catch((error: unknown) => {
      if (refused.caught(error)) return error.value;
      throw error;
    });
}
