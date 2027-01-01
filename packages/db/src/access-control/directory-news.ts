import { type LoginProvider, listedIdOf } from "@werft-ai/platform";
import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  heldAddressNotices,
  loginDirectories,
  loginDirectoryPeople,
  loginMethods,
  loginProviders,
  memberships,
  users,
} from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import {
  type AccessEndsParts,
  eachOf,
  endAccess,
  enderOf,
  handEndTo,
  holdToEnd,
  receiptOf,
} from "./access-ends.ts";
import {
  addressSettled,
  companyAccountOff,
  directoryActs,
  keepUnprovenApart,
  keptByList,
  listedAsAnother,
  onAsAnother,
  signedInByAnother,
} from "./company-accounts.ts";
import { BACK_AS_MEMBER, BLOCK_OFF, replacedIn } from "./member-blocks.ts";
import { releaseSessionsOf } from "./members.ts";
import { isPrimaryOwner } from "./people-locks.ts";
import { waysBackIn } from "./sign-in-ways.ts";
import {
  holdAddress,
  linkedAgain,
  unlinked,
  unlinkedAtOnce,
} from "./unlinked-members.ts";

// What a provider says of an account is kept first (`active`), and acted on
// after: `acted` is the word that was, so one that failed is taken up again.

type AccountNews = { workspaceId: string; providerId: string; account: string };
/** `userId`: the member whose address `account` is, or who signs in by it. */
type MemberAccountNews = AccountNews & { userId: string };

export type DirectoryNewsParts = AccessEndsParts & {
  /** The workspace the installation's providers sign in to; null before setup. */
  ownerWorkspace(db: Database): Promise<string | null>;
  /**
   * Tells the owners of an account that is nobody's: `unmatched` when several
   * members have its addresses, `held_off` when it is off and one has.
   */
  tellOwnersOfUnmatched(
    tx: Database,
    news: MemberAccountNews,
    as: "unmatched" | "held_off",
  ): Promise<void>;
  /**
   * Tells the owners of an account that was not taken for the member's who has
   * the address. False when no owner could be told.
   */
  tellOwnersOfHeldAddress(
    tx: Database,
    news: MemberAccountNews,
    as: HeldAs | "primary_owner",
    /** They have no way to sign in and connect it. */
    stuck: boolean,
  ): Promise<boolean>;
};

/**
 * How an account and a member came apart: another one has their address
 * (`held`), theirs was given another id while they are in or not (`unlinked`,
 * `unlinked_off`), theirs went off and is on again with another address
 * (`renamed`) or with no id then or now (`unnumbered`), or the same one signs
 * in by another id (`sign_in_changed`).
 */
export type HeldAs =
  | "held"
  | "unlinked"
  | "unlinked_off"
  | "renamed"
  | "unnumbered"
  | "sign_in_changed";

/** What an owner answers by turning the member on, which is not to be undone. */
const STAYED_OFF: ReadonlySet<HeldAs> = new Set(["renamed", "unnumbered"]);

/**
 * Tells the owners that an account is not taken for a member's, once until the
 * member is let back in or theirs is linked again, however often it is tried.
 */
export async function tellOfHeldAddress(
  tx: Database,
  userId: string,
  news: AccountNews,
  as: HeldAs,
  parts: Pick<DirectoryNewsParts, "tellOwnersOfHeldAddress">,
): Promise<void> {
  const said = { address: news.account, toldAs: as, toldAt: DB_NOW };
  const { toldAs } = heldAddressNotices;
  // Of two at once, one waits here and then finds it told.
  const first = await tx
    .insert(heldAddressNotices)
    .values({ userId, ...said })
    .onConflictDoUpdate({
      target: heldAddressNotices.userId,
      set: said,
      // Told again only where there is another thing to do than they were told.
      setWhere: sql`${heldAddressNotices.address} <> ${news.account} OR ${
        as === "sign_in_changed"
          ? sql`false`
          : STAYED_OFF.has(as)
            ? notInArray(toldAs, [...STAYED_OFF])
            : eq(toldAs, "sign_in_changed")
      }`,
    })
    .returning({ userId: heldAddressNotices.userId });
  if (first.length === 0) return;
  // Turning somebody off and on is not for the primary owner.
  const primary =
    as !== "sign_in_changed" &&
    !STAYED_OFF.has(as) &&
    (await isPrimaryOwner(tx, userId, null));
  const { providerId } = news;
  const off = !(await isIn(tx, userId));
  const way = (await waysBackIn(tx, [{ userId, off }], providerId)).get(userId);
  const told = await parts.tellOwnersOfHeldAddress(
    tx,
    { ...news, userId },
    primary ? "primary_owner" : as,
    // The account of one renamed is theirs once they are on: nothing is to be
    // connected.
    as === "renamed" ? way === "none" : way !== "connect",
  );
  if (!told) await addressSettled(tx, userId);
}

/**
 * The member's account was given another id and is theirs no more: keeps that,
 * and tells the owners. `unnumbered`: it is the first id it was given, so
 * nothing says whether it is the same account.
 */
export async function cameApart(
  tx: Database,
  userId: string,
  providerId: string,
  unnumbered: boolean,
  parts: DirectoryNewsParts,
): Promise<void> {
  const workspaceId = await parts.ownerWorkspace(tx);
  if (workspaceId === null) return;
  const person = { workspaceId, userId };
  await unlinked(tx, person, providerId, parts.writeReceipt);
  await tellOfUnlinked(tx, userId, providerId, unnumbered, parts);
}

async function tellOfUnlinked(
  tx: Database,
  userId: string,
  providerId: string,
  unnumbered: boolean,
  parts: DirectoryNewsParts,
): Promise<void> {
  // Whatever they were told before was of an account that was still theirs.
  await addressSettled(tx, userId);
  const off = unnumbered ? "unnumbered" : "unlinked_off";
  const as = (await isIn(tx, userId)) ? "unlinked" : off;
  await tellOfMember(tx, userId, providerId, as, parts);
}

/** `tellOfHeldAddress` by the address the member has here. */
async function tellOfMember(
  tx: Database,
  userId: string,
  providerId: string,
  as: HeldAs,
  parts: DirectoryNewsParts,
): Promise<void> {
  const workspaceId = await parts.ownerWorkspace(tx);
  const [member] = await tx
    .select({ account: users.email })
    .from(users)
    .where(eq(users.id, userId));
  if (workspaceId === null || !member) return;
  const news = { workspaceId, providerId, ...member };
  await tellOfHeldAddress(tx, userId, news, as, parts);
}

type Named = Pick<Row, "addresses" | "userName">;
type Numbered = Named & Pick<Row, "externalId">;

/** What an account is known by: its addresses, or its name when it has none. */
const namesOf = ({ addresses, userName }: Named): string[] =>
  addresses.length > 0 ? addresses : [userName.toLowerCase()];

/** `offAs` of an account that goes off: empty where the list has no id for it. */
export const wentOffAs = (account: Numbered, issuer: string): string[] =>
  listedIdOf(issuer, account.externalId) === null ? [] : namesOf(account);

/**
 * `offAs` once the account is on: null where it is on as what it went off as,
 * under an id both times. Another id makes it another account (`cameApart`).
 */
export function stillOffAs(
  offAs: string[] | null,
  account: Numbered,
  issuer: string,
): string[] | null {
  if (offAs === null) return null;
  if (listedIdOf(issuer, account.externalId) === null) return [];
  const now = new Set(namesOf(account));
  return offAs.length === now.size && offAs.every((name) => now.has(name))
    ? null
    : offAs;
}

/** Whether they are a member who is neither disabled nor blocked. */
export const isIn = async (tx: Database, userId: string): Promise<boolean> =>
  (
    await tx
      .select({ id: users.id })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(users.id, userId), IN))
      .limit(1)
  ).length > 0;

const IN = and(
  isNull(users.disabledAt),
  isNull(memberships.disabledAt),
  isNull(memberships.blockedAt),
);

const LINKS = "login_provider" as const;

type Row = typeof loginDirectoryPeople.$inferSelect;
/** An account something was said of, and its provider's issuer. */
type Heard = Row & { active: boolean; issuer: LoginProvider["issuer"] };

const isNews = sql`${loginDirectoryPeople.active} IS NOT NULL
  AND ${loginDirectoryPeople.active} IS DISTINCT FROM ${loginDirectoryPeople.acted}`;

/**
 * The account under its lock, with something said of it to act on. Its
 * provider's row is held first, as whoever stops following it takes the two.
 */
async function lockedNews(tx: Database, id: string): Promise<Heard | null> {
  await tx
    .select({ id: loginProviders.id })
    .from(loginProviders)
    .where(
      inArray(
        loginProviders.id,
        tx
          .select({ id: loginDirectoryPeople.providerId })
          .from(loginDirectoryPeople)
          .where(eq(loginDirectoryPeople.id, id)),
      ),
    )
    .for("share");
  const [found] = await tx
    .select({ row: loginDirectoryPeople, issuer: loginProviders.issuer })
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
        eq(loginDirectoryPeople.id, id),
        isNews,
        eq(loginProviders.enabled, true),
        notDeleted(loginProviders),
      ),
    )
    .for("update", { of: loginDirectoryPeople });
  const active = found?.row.active;
  return found === undefined || active === null || active === undefined
    ? null
    : { ...found.row, active, issuer: found.issuer };
}

const actedOn = (tx: Database, { id, active }: Pick<Row, "id" | "active">) =>
  tx
    .update(loginDirectoryPeople)
    .set({ acted: active })
    .where(eq(loginDirectoryPeople.id, id));

/**
 * The members the account may be: whom the provider signs in by its id, or
 * else whoever has one of its addresses.
 */
async function membersOf(
  tx: Database,
  row: Row & { issuer: string },
  workspaceId: string,
): Promise<{ by: "id" | "address"; found: string[]; address?: string }> {
  if (row.externalId !== null) {
    const signedIn = await tx
      .select({ userId: loginMethods.userId })
      .from(loginMethods)
      .where(
        and(
          eq(loginMethods.kind, "oidc"),
          eq(loginMethods.issuer, row.issuer),
          or(
            eq(loginMethods.subject, row.externalId),
            eq(loginMethods.accountId, row.externalId),
          ),
          notDeleted(loginMethods),
        ),
      );
    if (signedIn.length > 0) {
      return { by: "id", found: signedIn.map(({ userId }) => userId) };
    }
  }
  if (row.addresses.length === 0) return { by: "address", found: [] };
  const addressed = await tx
    .select({ userId: users.id, address: users.email })
    .from(users)
    .innerJoin(memberships, eq(memberships.userId, users.id))
    .where(
      and(
        eq(memberships.workspaceId, workspaceId),
        inArray(users.email, row.addresses),
      ),
    );
  const at = ({ address }: { address: string }) =>
    row.addresses.indexOf(address);
  addressed.sort((a, b) => at(a) - at(b));
  const [first] = addressed;
  return {
    by: "address",
    found: addressed.map(({ userId }) => userId),
    ...(first && { address: first.address }),
  };
}

/**
 * Finds whose the account is, once: from then on it is theirs by its id. Its
 * address makes it nobody's who has another account there, or whose was
 * deleted, or that somebody else signed in with: only they can connect it. One
 * found by its address alone while the member was off is let go once they are
 * in.
 */
async function link(
  tx: Database,
  id: string,
  workspaceId: string,
  parts: DirectoryNewsParts,
): Promise<string | null> {
  const row = await lockedNews(tx, id);
  if (row === null) return null;
  const { userId, providerId } = row;
  if (userId === null) return find(tx, row, workspaceId, parts);
  if (row.linkedWhileOff && (await isIn(tx, userId))) {
    const person = { workspaceId, userId };
    await keepUnprovenApart(tx, person, parts.writeReceipt);
    return find(tx, row, workspaceId, parts);
  }
  // Theirs still, and on again after they came back without it.
  if (row.active && !row.linkedWhileOff) {
    await linkedAgain(tx, userId, providerId);
  }
  return userId;
}

/** `link` of an account that is nobody's. */
async function find(
  tx: Database,
  row: Heard,
  workspaceId: string,
  parts: DirectoryNewsParts,
): Promise<string | null> {
  // Whoever is joining with one of the addresses holds it: this finds them, or
  // they see the account is off.
  for (const address of [...row.addresses].sort()) {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`login-email:${address}`}))`,
    );
  }
  const { by, found, address } = await membersOf(tx, row, workspaceId);
  const [userId] = found;
  if (userId !== undefined && found.length === 1) {
    const inNow = await isIn(tx, userId);
    const another =
      by === "id"
        ? (await tx.$count(
            loginDirectoryPeople,
            and(
              eq(loginDirectoryPeople.providerId, row.providerId),
              eq(loginDirectoryPeople.userId, userId),
              ne(loginDirectoryPeople.id, row.id),
              isNull(loginDirectoryPeople.deletedAt),
              // One that is off gives way to what they sign in with now.
              inNow
                ? sql`${loginDirectoryPeople.active} IS DISTINCT FROM false`
                : undefined,
            ),
          )) > 0
        : (await listedAsAnother(tx, row, userId)) ||
          (await signedInByAnother(
            tx,
            { issuer: row.issuer, ids: [row.externalId] },
            userId,
          ));
    if (!another) {
      // An account they had, deleted at the provider since, is theirs no more.
      const before = await tx
        .update(loginDirectoryPeople)
        .set({ userId: null, acted: sql`${loginDirectoryPeople.active}` })
        .where(
          and(
            eq(loginDirectoryPeople.providerId, row.providerId),
            eq(loginDirectoryPeople.userId, userId),
          ),
        )
        .returning({
          offAs: loginDirectoryPeople.offAs,
          linkedWhileOff: loginDirectoryPeople.linkedWhileOff,
        });
      // Deleted and made anew, it went off as the one before did, and is no
      // better known to be theirs.
      const offAs = before.find((one) => one.offAs !== null)?.offAs ?? null;
      const byAddressAlone =
        before.length > 0 ? before.every((one) => one.linkedWhileOff) : !inNow;
      const linkedWhileOff = by === "address" && byAddressAlone;
      await tx
        .update(loginDirectoryPeople)
        .set({
          userId,
          offAs: row.active
            ? stillOffAs(offAs, row, row.issuer)
            : (offAs ?? wentOffAs(row, row.issuer)),
          linkedWhileOff,
        })
        .where(eq(loginDirectoryPeople.id, row.id));
      if (!linkedWhileOff) await linkedAgain(tx, userId, row.providerId);
      if (linkedWhileOff || row.deletedAt !== null) {
        await holdAddress(tx, [userId], row.providerId);
      }
      // Theirs is back: that it comes apart again is news.
      if (before.length > 0) await addressSettled(tx, userId);
      return userId;
    }
  }
  if (userId !== undefined && row.deletedAt === null) {
    if (by === "address") {
      // Whoever is off comes back with their address held, whichever way.
      for (const id of [...found].sort()) {
        if (await isIn(tx, id)) continue;
        await holdAddress(tx, [id], row.providerId);
      }
    }
    const news = {
      workspaceId,
      providerId: row.providerId,
      // The one a member has: a sign-in with it tells of the same.
      account: address ?? row.addresses[0] ?? row.userName,
      userId,
    };
    if (found.length > 1) {
      await parts.tellOwnersOfUnmatched(tx, news, "unmatched");
    } else if (!row.active) {
      // Asks them to turn the member off, who may be already.
      if (await isPrimaryOwner(tx, userId, null)) {
        await parts.tellOwnersOfHeldAddress(tx, news, "primary_owner", false);
      } else if (await isIn(tx, userId)) {
        await parts.tellOwnersOfUnmatched(tx, news, "held_off");
      }
    } else if (by === "address") {
      const as = (await madeAnewUnnumbered(tx, row, userId))
        ? "unnumbered"
        : "held";
      await tellOfHeldAddress(tx, userId, news, as, parts);
    }
  }
  await actedOn(tx, row);
  return null;
}

/**
 * Whether the member is off, their account was deleted, and nothing but the
 * lack of an id tells the new one with their address from it. Not where the
 * owners were told of one with it already: there is no more to do than then.
 */
async function madeAnewUnnumbered(
  tx: Database,
  row: Heard,
  userId: string,
): Promise<boolean> {
  const theirs = await tx
    .select({
      externalId: loginDirectoryPeople.externalId,
      deletedAt: loginDirectoryPeople.deletedAt,
    })
    .from(loginDirectoryPeople)
    .where(
      and(
        eq(loginDirectoryPeople.providerId, row.providerId),
        eq(loginDirectoryPeople.userId, userId),
      ),
    );
  const listed = [row, ...theirs].map(({ externalId }) =>
    listedIdOf(row.issuer, externalId),
  );
  return (
    theirs.length > 0 &&
    theirs.every(({ deletedAt }) => deletedAt !== null) &&
    listed.includes(null) &&
    !(await isIn(tx, userId)) &&
    (await tx.$count(
      heldAddressNotices,
      eq(heldAddressNotices.userId, userId),
    )) === 0
  );
}

/** Does to the member what the provider said of their account. */
async function act(
  tx: Database,
  id: string,
  person: { workspaceId: string; userId: string },
  parts: DirectoryNewsParts,
): Promise<void> {
  const held = await holdToEnd(tx, person);
  const row = await lockedNews(tx, id);
  if (row === null || row.userId !== person.userId) return;
  const by = { via: LINKS, providerId: row.providerId };
  const { target } = held;
  if (!row.active) {
    if (target && held.live(target) && target.blockedAt === null) {
      await endAccess(tx, person, held, by, parts);
    }
  } else if (
    (await replacedIn(tx, person.userId)) === null &&
    target?.endedByProviderId === row.providerId &&
    // The provider's id may outlast its word: what keeps them out now decides.
    (target.membershipDisabledAt === null
      ? target.blockedVia
      : target.disabledVia) === LINKS
  ) {
    const elsewhere = await companyAccountOff(tx, { userId: person.userId });
    const another = await onAsAnother(tx, person.userId);
    if (elsewhere !== null) {
      await handEndTo(tx, person, elsewhere.id);
    } else if (another !== null) {
      const { providerId, as } = another;
      await tellOfMember(tx, person.userId, providerId, as, parts);
    } else {
      const disabled = target.membershipDisabledAt !== null;
      await tx
        .update(memberships)
        .set(disabled ? BACK_AS_MEMBER : BLOCK_OFF)
        .where(
          and(
            eq(memberships.workspaceId, person.workspaceId),
            eq(memberships.userId, person.userId),
          ),
        );
      await keepUnprovenApart(tx, person, parts.writeReceipt);
      await addressSettled(tx, person.userId);
      const released =
        disabled &&
        (await releaseSessionsOf(tx, person.userId, person.workspaceId));
      await parts.writeReceipt(
        tx,
        receiptOf(person, disabled ? "enable_member" : "unblock_member", {
          ...(await enderOf(tx, by)),
          ...(released && {
            sessions_released: released.sessionsReleased,
            role: "member",
            previous_role: target.role,
          }),
        }),
      );
    }
  }
  await actedOn(tx, row);
}

/** Acts on what is new of these accounts, or of every provider's; of how many. */
export async function actOnDirectoryNews(
  db: Database,
  parts: DirectoryNewsParts,
  of: { personId: string } | { providerId: string } | "all",
): Promise<number> {
  const workspaceId = await parts.ownerWorkspace(db);
  if (workspaceId === null) return 0;
  // Those still there ahead of those deleted: someone given a new account is
  // the new one's by the time the old one's end is read.
  const news = await db
    .select({
      id: loginDirectoryPeople.id,
      acts: sql<boolean>`${directoryActs}`,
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
        isNews,
        eq(loginProviders.enabled, true),
        notDeleted(loginProviders),
        of === "all"
          ? undefined
          : "personId" in of
            ? eq(loginDirectoryPeople.id, of.personId)
            : eq(loginDirectoryPeople.providerId, of.providerId),
      ),
    )
    .orderBy(
      sql`${loginDirectoryPeople.deletedAt} IS NOT NULL`,
      sql`${loginDirectoryPeople.active} DESC`,
      loginDirectoryPeople.id,
    );
  await eachOf(news, async ({ id, acts }) => {
    const userId = await db.transaction((tx) =>
      link(tx, id, workspaceId, parts),
    );
    if (userId === null || !acts) return;
    await db.transaction((tx) => act(tx, id, { workspaceId, userId }, parts));
  });
  return news.length;
}

/**
 * Has the accounts looked at again that were found by the address of somebody
 * who was off then and is in now, whichever way they came back: `link` lets
 * them go.
 */
export async function letGoOfReturned(db: Database): Promise<void> {
  const found = await db
    .select({ id: loginDirectoryPeople.id })
    .from(loginDirectoryPeople)
    .innerJoin(users, eq(users.id, loginDirectoryPeople.userId))
    .innerJoin(memberships, eq(memberships.userId, users.id))
    .where(
      and(
        eq(loginDirectoryPeople.linkedWhileOff, true),
        isNotNull(loginDirectoryPeople.active),
        isNotNull(loginDirectoryPeople.acted),
        IN,
      ),
    );
  for (const { id } of found) {
    await db
      .update(loginDirectoryPeople)
      .set({ acted: null })
      .where(eq(loginDirectoryPeople.id, id));
  }
}

/** The members whose access ends once what the provider says counts. */
export const membersToEnd = (db: Database, providerId: string) =>
  db
    .select({ userId: users.id, displayName: users.displayName })
    .from(loginDirectoryPeople)
    .innerJoin(users, eq(users.id, loginDirectoryPeople.userId))
    .innerJoin(memberships, eq(memberships.userId, users.id))
    .where(
      and(
        eq(loginDirectoryPeople.providerId, providerId),
        isNotNull(loginDirectoryPeople.userId),
        eq(loginDirectoryPeople.active, false),
        isNews,
        IN,
      ),
    )
    .orderBy(users.displayName, users.id);

/**
 * Accounts said to be off that are yet to be looked at for whose they are:
 * until they are, `membersToEnd` may leave somebody out.
 */
export const unreadNews = (db: Database, providerId: string) =>
  db.$count(
    loginDirectoryPeople,
    and(
      eq(loginDirectoryPeople.providerId, providerId),
      isNull(loginDirectoryPeople.userId),
      eq(loginDirectoryPeople.active, false),
      isNews,
    ),
  );

/**
 * Lets what the provider says count with nobody asked, where its first check
 * leaves nobody to ask an owner about.
 */
export async function countUnasked(
  db: Database,
  providerId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    // The row is held first, as an owner's agreement holds it.
    const [directory] = await tx
      .select({
        actsSince: loginDirectories.actsSince,
        heardAt: loginDirectories.heardAt,
      })
      .from(loginDirectories)
      .where(eq(loginDirectories.providerId, providerId))
      .for("update");
    if (
      !directory ||
      directory.actsSince !== null ||
      directory.heardAt === null ||
      (await unreadNews(tx, providerId)) > 0 ||
      (await membersToEnd(tx, providerId).limit(1)).length > 0
    ) {
      return;
    }
    await tx
      .update(loginDirectories)
      .set({ actsSince: DB_NOW })
      .where(eq(loginDirectories.providerId, providerId));
  });
}

/**
 * Forgets the accounts of the company the provider was connected to, ahead of
 * another's. Members who are off stay known as somebody it had: an account
 * with their address at the new company does not bring them back. How many who
 * are in are left with none.
 */
export async function leaveCompany(
  tx: Database,
  providerId: string,
): Promise<number> {
  const its = eq(loginDirectoryPeople.providerId, providerId);
  const areIn = inArray(
    loginDirectoryPeople.userId,
    tx
      .select({ id: users.id })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(IN),
  );
  const left = await tx
    .selectDistinct({ userId: loginDirectoryPeople.userId })
    .from(loginDirectoryPeople)
    .where(and(its, areIn))
    .orderBy(loginDirectoryPeople.userId);
  // Ahead of the accounts, which say whose address is to be held.
  await forgetDirectoryWord(tx, providerId);
  await tx
    .delete(loginDirectoryPeople)
    .where(and(its, or(isNull(loginDirectoryPeople.userId), areIn)));
  await unlinkedAtOnce(
    tx,
    left.flatMap(({ userId }) => userId ?? []),
    providerId,
  );
  await tx
    .update(loginDirectoryPeople)
    .set({
      deletedAt: sql`coalesce(${loginDirectoryPeople.deletedAt}, ${DB_NOW})`,
    })
    .where(its);
  return left.length;
}

/**
 * Forgets what the provider said, as it is no longer followed: nobody's access
 * changes, and nothing keeps anybody out. The ids it was given stay its, a
 * member's account that was deleted stays known as one, and every address its
 * list kept from being taken is held (`keptByList`). Every way to forget a list
 * comes by here first, with the provider's row held, and on where it was.
 */
export async function forgetDirectoryWord(
  tx: Database,
  providerId: string,
): Promise<void> {
  await holdAddress(tx, await keptByList(tx, providerId), providerId);
  const its = eq(loginDirectoryPeople.providerId, providerId);
  // When it was heard goes with what was: it is asked again as from the start.
  await tx
    .update(loginDirectories)
    .set({
      heardAt: null,
      nextCheckAt: sql`CASE WHEN ${loginDirectories.nextCheckAt} IS NOT NULL THEN ${DB_NOW} END`,
    })
    .where(eq(loginDirectories.providerId, providerId));
  await tx
    .delete(loginDirectoryPeople)
    .where(
      and(
        its,
        isNotNull(loginDirectoryPeople.deletedAt),
        isNull(loginDirectoryPeople.userId),
      ),
    );
  await tx
    .update(loginDirectoryPeople)
    .set({ active: null, acted: null })
    .where(its);
}
