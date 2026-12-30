import type { ExternalSignInInput, LiveMembership } from "@werft-ai/platform";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { loginMethods, users, webSessions } from "../schema.ts";
import { deletedBy } from "../soft-delete.ts";
import {
  accountToJoin,
  joinsByAddress,
  signedIn,
  signsInAsAnother,
  waysIn,
} from "./company-accounts.ts";
import { landingOf } from "./member-blocks.ts";
import { deletePhotoFrom } from "./profiles.ts";
import { wakeRevokedWebSessions } from "./web-session-wake.ts";

// Whose an external account with no link yet is, and the link itself.

/** The person such an account is linked to, whose row is locked. */
export interface Joined {
  readonly userId: string;
  readonly membership: LiveMembership;
  readonly via: "verified_email" | "company_account";
  readonly emailAtLink: string | null;
}

type Account = Pick<ExternalSignInInput, "issuer" | "subject" | "accountId">;

/**
 * Whether an enabled account may have an external account of `issuer`
 * linked to it by its verified address, and the membership it then signs
 * in through. Also what a provider test previews, so the two cannot drift.
 */
export async function verifiedEmailJoinOf(
  db: Database,
  userId: string,
  issuer: string,
): Promise<LiveMembership | "rejected" | "link_required"> {
  const membership = await landingOf(db, userId);
  if (!membership) return "rejected";
  // The primary owner is joined too: the link adds a way in and leaves
  // the password, so the break-glass sign-in stays as it was.
  const [sameIssuer] = await db
    .select({ id: loginMethods.id })
    .from(loginMethods)
    .where(waysIn(userId, issuer));
  return sameIssuer && !(await joinsByAddress(db, { userId, issuer }))
    ? "link_required"
    : membership;
}

/**
 * The one account that has the address the provider vouches for. The only
 * path that joins by email, for a sign-in and an invite's sign-up alike.
 * `vouchedEmail` must be normalized and owned by the person by the provider's
 * word (ownsAddress); without one nothing is joined.
 *
 * The caller holds the subject lock, the provider row FOR SHARE and the
 * address lock; this locks the user.
 *
 * Refused: a disabled account or one with no live membership (`rejected`,
 * which says nothing of the account); one that has another subject of this
 * issuer (`link_required`); one a followed provider gave away (`address_held`).
 */
export async function joinedByVerifiedEmail(
  tx: Database,
  { issuer, subject, vouchedEmail }: Account & { vouchedEmail: string },
): Promise<
  Joined | "no_account" | "address_held" | "link_required" | "rejected"
> {
  const [user] = await tx
    .select({ id: users.id, disabledAt: users.disabledAt })
    .from(users)
    .where(eq(users.email, vouchedEmail))
    .for("update");
  if (!user) return "no_account";
  if (user.disabledAt !== null) return "rejected";
  const userId = user.id;
  const signsIn = { issuer, subject, address: vouchedEmail, userId };
  if (await signsInAsAnother(tx, signsIn)) return "address_held";
  const membership = await verifiedEmailJoinOf(tx, userId, issuer);
  if (typeof membership === "string") return membership;
  const via = "verified_email";
  return { userId, membership, via, emailAtLink: vouchedEmail };
}

/**
 * The member an owner took the new account for, by the id the provider's list
 * has for it. No word on its address is asked for. Null where it is nobody's
 * (`accountToJoin`). Locks the user as `joinedByVerifiedEmail`.
 */
export async function joinedByCompanyAccount(
  tx: Database,
  account: Account,
): Promise<Joined | null> {
  const userId = await accountToJoin(tx, account);
  if (userId === null) return null;
  await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, userId))
    .for("update");
  const membership = await landingOf(tx, userId);
  // Asked again under the lock: another sign-in may have come first.
  if (!membership || (await accountToJoin(tx, account)) !== userId) return null;
  return { userId, membership, via: "company_account", emailAtLink: null };
}

/**
 * Links the account, unconfirmed. What they signed in with at the provider
 * before, which is only left where this one takes its place, ends with its
 * sessions; the ids of those.
 */
export async function linkAccount(
  tx: Database,
  input: Account & { newLoginMethodId: string },
  { userId, emailAtLink }: Joined,
): Promise<string[]> {
  const { issuer, subject } = input;
  const rows = await tx
    .update(loginMethods)
    .set(deletedBy(userId))
    .where(waysIn(userId, issuer))
    .returning({ id: loginMethods.id });
  const replaced = rows.map(({ id }) => id);
  if (replaced.length > 0) {
    const revoked = await tx
      .update(webSessions)
      .set({ revokedAt: DB_NOW })
      .where(
        and(
          inArray(webSessions.loginMethodId, replaced),
          isNull(webSessions.revokedAt),
        ),
      )
      .returning({ id: webSessions.id });
    await wakeRevokedWebSessions(tx, revoked);
    for (const id of replaced) await deletePhotoFrom(tx, id);
  }
  await signedIn(tx, { ...input, userId, as: "new" });
  await tx.insert(loginMethods).values({
    id: input.newLoginMethodId,
    userId,
    kind: "oidc",
    issuer,
    subject,
    emailAtLink,
    lastLoginAt: DB_NOW,
    confirmed: false,
  });
  return replaced;
}
