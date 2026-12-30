import type { LoginProvider } from "@werft-ai/platform";
import { and, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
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
import { companyAccountOff, directoryActs } from "./company-accounts.ts";
import { MEMBERSHIP_ON } from "./member-blocks.ts";
import { releaseSessionsOf } from "./members.ts";

// What a provider says of an account is kept first (`active`), and acted on
// after: `acted` is the word that was, so one that failed is taken up again.

export type DirectoryNewsParts = AccessEndsParts & {
  /** The workspace the installation's providers sign in to; null before setup. */
  ownerWorkspace(db: Database): Promise<string | null>;
  /** Tells the owners of an account that is off and may be more than one's. */
  tellOwnersOfUnmatched(
    tx: Database,
    news: { workspaceId: string; providerId: string; account: string },
  ): Promise<void>;
};

const LINKS = "login_provider" as const;

type Row = typeof loginDirectoryPeople.$inferSelect;

const isNews = sql`${loginDirectoryPeople.active} IS NOT NULL
  AND ${loginDirectoryPeople.active} IS DISTINCT FROM ${loginDirectoryPeople.acted}`;

/** The account under its lock, with something said of it to act on. */
async function lockedNews(
  tx: Database,
  id: string,
): Promise<
  (Row & { active: boolean; issuer: LoginProvider["issuer"] }) | null
> {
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
): Promise<string[]> {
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
    if (signedIn.length > 0) return signedIn.map(({ userId }) => userId);
  }
  if (row.addresses.length === 0) return [];
  const addressed = await tx
    .select({ userId: users.id })
    .from(users)
    .innerJoin(memberships, eq(memberships.userId, users.id))
    .where(
      and(
        eq(memberships.workspaceId, workspaceId),
        inArray(users.email, row.addresses),
      ),
    );
  return addressed.map(({ userId }) => userId);
}

/** Finds whose the account is, once: from then on it is theirs by its id. */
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
  const found = await membersOf(tx, row, workspaceId);
  const [userId] = found;
  if (userId !== undefined && found.length === 1) {
    const [other] = await tx
      .select({ id: loginDirectoryPeople.id })
      .from(loginDirectoryPeople)
      .where(
        and(
          eq(loginDirectoryPeople.providerId, row.providerId),
          eq(loginDirectoryPeople.userId, userId),
          ne(loginDirectoryPeople.id, row.id),
          isNull(loginDirectoryPeople.deletedAt),
        ),
      );
    if (other === undefined) {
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
  if (found.length > 0 && !row.active && row.deletedAt === null) {
    await parts.tellOwnersOfUnmatched(tx, {
      workspaceId,
      providerId: row.providerId,
      account: row.addresses[0] ?? row.userName,
    });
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
  } else if (target?.endedByProviderId === row.providerId) {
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
        isNull(users.disabledAt),
        isNull(memberships.disabledAt),
        isNull(memberships.blockedAt),
      ),
    )
    .orderBy(users.displayName, users.id);

/**
 * Forgets what the provider said, as it is no longer followed: nobody's access
 * changes, and nothing keeps anybody out. The ids it was given stay its.
 */
export async function forgetDirectoryWord(
  tx: Database,
  providerId: string,
): Promise<void> {
  const its = eq(loginDirectoryPeople.providerId, providerId);
  await tx
    .delete(loginDirectoryPeople)
    .where(and(its, isNotNull(loginDirectoryPeople.deletedAt)));
  await tx
    .update(loginDirectoryPeople)
    .set({ active: null, acted: null })
    .where(its);
}
