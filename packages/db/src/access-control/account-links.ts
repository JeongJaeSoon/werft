import type { ExternalSignInInput, LiveMembership } from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { loginMethods, users } from "../schema.ts";
import { signsInAsAnother, waysIn } from "./company-accounts.ts";
import { landingOf } from "./member-blocks.ts";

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
  return sameIssuer ? "link_required" : membership;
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
 * issuer (`link_required`); one whose address may be another's
 * (`address_held`, `signsInAsAnother`).
 */
export async function joinedByVerifiedEmail(
  tx: Database,
  {
    issuer,
    subject,
    accountId,
    vouchedEmail,
  }: Pick<ExternalSignInInput, "issuer" | "subject" | "accountId"> & {
    vouchedEmail: string;
  },
): Promise<
  | { userId: string; membership: LiveMembership }
  | "no_account"
  | "address_held"
  | "link_required"
  | "rejected"
> {
  const [user] = await tx
    .select({ id: users.id, disabledAt: users.disabledAt })
    .from(users)
    .where(eq(users.email, vouchedEmail))
    .for("update");
  if (!user) return "no_account";
  if (user.disabledAt !== null) return "rejected";
  const userId = user.id;
  const signsIn = { issuer, subject, accountId, address: vouchedEmail, userId };
  if (await signsInAsAnother(tx, signsIn)) return "address_held";
  const membership = await verifiedEmailJoinOf(tx, userId, issuer);
  return typeof membership === "string" ? membership : { userId, membership };
}
