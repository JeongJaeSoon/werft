import type { LoginProvider } from "@werft-ai/platform";
import { and, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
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
  listedAsAnother,
} from "./company-accounts.ts";
import { MEMBERSHIP_ON } from "./member-blocks.ts";
import { releaseSessionsOf } from "./members.ts";

// What a provider says of an account is kept first (`active`), and acted on
// after: `acted` is the word that was, so one that failed is taken up again.

export type DirectoryNewsParts = AccessEndsParts & {
  /** The workspace the installation's providers sign in to; null before setup. */
  ownerWorkspace(db: Database): Promise<string | null>;
  /**
   * Tells the owners of an account that is nobody's: `unmatched` when several
   * members have its addresses, `held_off` when it is off and one has.
   */
  tellOwnersOfUnmatched(
    tx: Database,
    news: { workspaceId: string; providerId: string; account: string },
    as: "unmatched" | "held_off",
  ): Promise<void>;
  /**
   * Tells the owners of an account whose address stays with somebody else's;
   * false when there was no way to.
   */
  tellOwnersOfHeldAddress(
    tx: Database,
    news: { workspaceId: string; providerId: string; account: string },
  ): Promise<boolean>;
};

/**
 * Tells the owners that another account has a member's address, once until the
 * member is let back in, however often it is tried.
 */
export async function tellOfHeldAddress(
  tx: Database,
  userId: string,
  news: { workspaceId: string; providerId: string; account: string },
  parts: Pick<DirectoryNewsParts, "tellOwnersOfHeldAddress">,
): Promise<void> {
  const said = { address: news.account, toldAt: DB_NOW };
  // Of two at once, one waits here and then finds it told.
  const first = await tx
    .insert(heldAddressNotices)
    .values({ userId, ...said })
    .onConflictDoUpdate({
      target: heldAddressNotices.userId,
      set: said,
      setWhere: ne(heldAddressNotices.address, news.account),
    })
    .returning({ userId: heldAddressNotices.userId });
  if (first.length > 0 && !(await parts.tellOwnersOfHeldAddress(tx, news))) {
    await addressSettled(tx, userId);
  }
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

const isNews = sql`${loginDirectoryPeople.active} IS NOT NULL
  AND ${loginDirectoryPeople.active} IS DISTINCT FROM ${loginDirectoryPeople.acted}`;

/**
 * The account under its lock, with something said of it to act on. Its
 * provider's row is held first, as whoever stops following it takes the two.
 */
async function lockedNews(
  tx: Database,
  id: string,
): Promise<
  (Row & { active: boolean; issuer: LoginProvider["issuer"] }) | null
> {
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
          eq(loginMethods.subject, row.externalId),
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
  const [first] = addressed;
  return {
    by: "address",
    found: addressed.map(({ userId }) => userId),
    ...(first && addressed.length === 1 && { address: first.address }),
  };
}

/**
 * Finds whose the account is, once: from then on it is theirs by its id. Its
 * address makes it nobody's who has another account there, or whose was
 * deleted: an owner says whether it is the same person.
 */
async function link(
  tx: Database,
  id: string,
  workspaceId: string,
  parts: DirectoryNewsParts,
): Promise<string | null> {
  const row = await lockedNews(tx, id);
  if (row === null) return null;
  if (row.userId !== null) return row.userId;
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
    const another =
      by === "id"
        ? (await tx.$count(
            loginDirectoryPeople,
            and(
              eq(loginDirectoryPeople.providerId, row.providerId),
              eq(loginDirectoryPeople.userId, userId),
              ne(loginDirectoryPeople.id, row.id),
              isNull(loginDirectoryPeople.deletedAt),
            ),
          )) > 0
        : await listedAsAnother(tx, row, userId);
    if (!another) {
      // An account they had, deleted at the provider since, is theirs no more.
      await tx
        .update(loginDirectoryPeople)
        .set({ userId: null, acted: sql`${loginDirectoryPeople.active}` })
        .where(
          and(
            eq(loginDirectoryPeople.providerId, row.providerId),
            eq(loginDirectoryPeople.userId, userId),
          ),
        );
      await tx
        .update(loginDirectoryPeople)
        .set({ userId })
        .where(eq(loginDirectoryPeople.id, row.id));
      return userId;
    }
  }
  if (found.length > 0 && row.deletedAt === null) {
    const news = {
      workspaceId,
      providerId: row.providerId,
      // The one a member has: a sign-in with it tells of the same.
      account: address ?? row.addresses[0] ?? row.userName,
    };
    if (found.length > 1 || userId === undefined) {
      await parts.tellOwnersOfUnmatched(tx, news, "unmatched");
    } else if (!row.active) {
      // Asks them to turn the member off, who may be already.
      if (await isIn(tx, userId)) {
        await parts.tellOwnersOfUnmatched(tx, news, "held_off");
      }
    } else if (by === "address") {
      await tellOfHeldAddress(tx, userId, news, parts);
    }
  }
  await actedOn(tx, row);
  return null;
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
    target?.endedByProviderId === row.providerId &&
    // The provider's id may outlast its word: what keeps them out now decides.
    (target.membershipDisabledAt === null
      ? target.blockedVia
      : target.disabledVia) === LINKS
  ) {
    const elsewhere = await companyAccountOff(tx, { userId: person.userId });
    if (elsewhere !== null) {
      await handEndTo(tx, person, elsewhere.id);
    } else {
      const disabled = target.membershipDisabledAt !== null;
      await tx
        .update(memberships)
        .set({ ...MEMBERSHIP_ON, ...(disabled && { role: "member" }) })
        .where(
          and(
            eq(memberships.workspaceId, person.workspaceId),
            eq(memberships.userId, person.userId),
          ),
        );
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
 * with their address at the new company does not bring them back.
 */
export async function leaveCompany(
  tx: Database,
  providerId: string,
): Promise<void> {
  const its = eq(loginDirectoryPeople.providerId, providerId);
  await tx
    .delete(loginDirectoryPeople)
    .where(
      and(
        its,
        or(
          isNull(loginDirectoryPeople.userId),
          inArray(
            loginDirectoryPeople.userId,
            tx
              .select({ id: users.id })
              .from(memberships)
              .innerJoin(users, eq(users.id, memberships.userId))
              .where(IN),
          ),
        ),
      ),
    );
  await forgetDirectoryWord(tx, providerId);
  await tx
    .update(loginDirectoryPeople)
    .set({
      deletedAt: sql`coalesce(${loginDirectoryPeople.deletedAt}, ${DB_NOW})`,
    })
    .where(its);
}

/**
 * Forgets what the provider said, as it is no longer followed: nobody's access
 * changes, and nothing keeps anybody out. The ids it was given stay its, and a
 * member's account that was deleted stays known as one.
 */
export async function forgetDirectoryWord(
  tx: Database,
  providerId: string,
): Promise<void> {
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
