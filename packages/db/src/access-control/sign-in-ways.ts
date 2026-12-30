import type { WayBackIn } from "@werft-ai/contracts";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  loginMethods,
  loginProviders,
  loginSettings,
  unlinkedMembers,
  users,
} from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { addressGivenAway, unprovenOf } from "./company-accounts.ts";
import { confirmsPerson, passwordOpenTo } from "./login-settings.ts";

// What each of a person's ways to sign in is worth by what the providers' lists
// say of its account. Where no provider was ever followed, all of them work.

/** `gone`: the account is off or deleted there. `unsure`: it may be. */
export type Standing = "works" | "unsure" | "gone";

const at = sql.raw(`FROM login_directory_people a
  JOIN login_providers p ON p.id = a.provider_id
  WHERE p.issuer = login_methods.issuer AND p.deleted_at IS NULL`);
const byId = sql.raw(
  "a.external_id IN (login_methods.subject, login_methods.account_id)",
);
const theirs = sql.raw("a.user_id = login_methods.user_id");
const live = sql.raw(
  "a.deleted_at IS NULL AND a.active IS DISTINCT FROM false",
);
// Whoever signed in with it since, or connected it, has shown that it works.
const shown = sql.raw(
  "GREATEST(login_methods.created_at, login_methods.last_login_at)",
);
const lost = sql`(a.deleted_at IS NULL OR ${shown} <= a.deleted_at)`;

/**
 * Of a row of `login_methods`. An account is looked for by the id it signs in
 * by; a service may list it under another, and then only whether one of the
 * person's is left there tells. One that was on when it was lost may only have
 * been given another id.
 */
export const standingOf = sql<Standing>`CASE
  WHEN login_methods.kind = 'password' THEN 'works'
  WHEN EXISTS (SELECT 1 ${at} AND ${byId} AND ${live}) THEN 'works'
  WHEN EXISTS (SELECT 1 ${at} AND ${byId} AND ${lost} AND a.active IS false)
    THEN 'gone'
  WHEN EXISTS (SELECT 1 ${at} AND ${byId} AND ${lost}) THEN 'unsure'
  WHEN EXISTS (SELECT 1 ${at} AND ${byId}) THEN 'works'
  WHEN EXISTS (SELECT 1 ${at} AND ${theirs} AND ${live}) THEN 'works'
  WHEN EXISTS (SELECT 1 ${at} AND ${theirs} AND ${lost}) THEN 'unsure'
  WHEN EXISTS (
    SELECT 1 FROM unlinked_members u JOIN login_providers p ON p.id = u.provider_id
    WHERE p.issuer = login_methods.issuer AND p.deleted_at IS NULL
      AND u.user_id = login_methods.user_id AND ${shown} <= u.unlinked_at)
    THEN 'unsure'
  ELSE 'works' END`;

type Way = {
  issuer: string | null;
  confirmed: boolean;
  standing: Standing;
  /** The password is open to them, or the provider is on. */
  open: boolean;
};

async function waysOf(
  db: Database,
  userIds: string[],
  enabledIssuers: ReadonlySet<string>,
): Promise<Map<string, Way[]>> {
  const [settings] = await db
    .select({
      passwordLogin: loginSettings.passwordLogin,
      emergencyLoginUserId: loginSettings.emergencyLoginUserId,
    })
    .from(loginSettings);
  // A password sign-in reads the hash, not the method row.
  const withPassword = await db
    .select({ userId: users.id })
    .from(users)
    .where(and(inArray(users.id, userIds), isNotNull(users.passwordHash)));
  const linked = await db
    .select({
      userId: loginMethods.userId,
      issuer: loginMethods.issuer,
      confirmed: confirmsPerson(db),
      standing: standingOf,
    })
    .from(loginMethods)
    .where(
      and(
        inArray(loginMethods.userId, userIds),
        eq(loginMethods.kind, "oidc"),
        notDeleted(loginMethods),
      ),
    );
  const ways = new Map<string, Way[]>(userIds.map((id) => [id, []]));
  for (const { userId } of withPassword) {
    ways.get(userId)?.push({
      issuer: null,
      confirmed: true,
      standing: "works",
      open: settings !== undefined && passwordOpenTo(settings, userId),
    });
  }
  for (const { userId, ...way } of linked) {
    const open = way.issuer !== null && enabledIssuers.has(way.issuer);
    ways.get(userId)?.push({ ...way, open });
  }
  return ways;
}

/**
 * What each of these people can do about a company account that is not known to
 * be theirs, once they are on. Left out is whoever has none, unless they are
 * off and nothing would let them in. For an owner only: it says who has a
 * password.
 */
export async function waysBackIn(
  db: Database,
  people: { userId: string; off: boolean }[],
  /** One more provider an account of theirs is at that is not known as theirs. */
  also?: string,
): Promise<Map<string, WayBackIn>> {
  if (people.length === 0) return new Map();
  const userIds = people.map(({ userId }) => userId);
  const providers = await db
    .select({ id: loginProviders.id, issuer: loginProviders.issuer })
    .from(loginProviders)
    .where(and(eq(loginProviders.enabled, true), notDeleted(loginProviders)));
  const issuerOf = new Map(providers.map(({ id, issuer }) => [id, issuer]));
  const issuers = new Set(issuerOf.values());
  const unproven = await unprovenOf(db, userIds);
  const apart = await db
    .select({
      userId: unlinkedMembers.userId,
      providerId: unlinkedMembers.providerId,
    })
    .from(unlinkedMembers)
    .where(inArray(unlinkedMembers.userId, userIds));
  const ways = await waysOf(db, userIds, issuers);
  const found = new Map<string, WayBackIn>();
  for (const { userId, off } of people) {
    const theirs = ways.get(userId) ?? [];
    const toConnect = new Set(
      [
        ...unproven.filter((one) => one.userId === userId),
        ...apart.filter((one) => one.userId === userId),
        ...(also === undefined ? [] : [{ providerId: also }]),
      ].flatMap(({ providerId }) => issuerOf.get(providerId) ?? []),
    );
    // An earlier account there has to be disconnected first, which only a way
    // that confirms them may do.
    const connects = (issuer: string) =>
      theirs.some(
        (way) =>
          way.open &&
          way.standing === "works" &&
          way.issuer !== issuer &&
          (way.confirmed || !theirs.some((one) => one.issuer === issuer)),
      );
    if (toConnect.size > 0 && [...toConnect].every(connects)) {
      found.set(userId, "connect");
      continue;
    }
    const none =
      !theirs.some((way) => way.open && way.standing !== "gone") &&
      // A first sign-in at a provider they have no account of joins by address.
      ([...issuers].every((issuer) =>
        theirs.some((way) => way.issuer === issuer),
      ) ||
        unproven.some((one) => one.userId === userId) ||
        (await addressTaken(db, userId, off)));
    if (none && (off || toConnect.size > 0)) found.set(userId, "none");
    else if (toConnect.size > 0) found.set(userId, "earlier");
  }
  return found;
}

async function addressTaken(
  db: Database,
  userId: string,
  returning: boolean,
): Promise<boolean> {
  const [person] = await db
    .select({ address: users.email })
    .from(users)
    .where(eq(users.id, userId));
  return (
    person !== undefined &&
    (await addressGivenAway(db, { ...person, userId, returning })) !== null
  );
}
