import { randomUUID } from "node:crypto";
import type {
  ReauthMethod,
  ReauthProof,
  ReauthRefusal,
} from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { loginMethods, loginProviders, users, webSessions } from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { liveOf } from "./login-sessions.ts";

/** The provider account a live session was signed in with. */
async function sessionAccount(
  db: Database,
  input: { sessionId: string; userId: string },
) {
  const [row] = await db
    .select({ issuer: loginMethods.issuer, subject: loginMethods.subject })
    .from(webSessions)
    .innerJoin(
      loginMethods,
      and(
        eq(loginMethods.id, webSessions.loginMethodId),
        eq(loginMethods.userId, webSessions.userId),
        eq(loginMethods.kind, "oidc"),
        notDeleted(loginMethods),
      ),
    )
    .where(and(eq(webSessions.id, input.sessionId), liveOf(input.userId)));
  return row;
}

export async function reauthMethod(
  db: Database,
  input: { sessionId: string; userId: string },
): Promise<ReauthMethod | null> {
  const [user] = await db
    .select({ passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, input.userId));
  if (user?.passwordHash != null) return { kind: "password" };
  const account = await sessionAccount(db, input);
  if (!account?.issuer) return null;
  const [provider] = await db
    .select({ id: loginProviders.id })
    .from(loginProviders)
    .where(
      and(
        eq(loginProviders.issuer, account.issuer),
        notDeleted(loginProviders),
      ),
    );
  return provider ? { kind: "provider", providerId: provider.id } : null;
}

/**
 * Whether the proof still holds: the id the receipt of the action takes, or
 * why not. A confirmation at the provider is used up by that receipt, written
 * in this transaction, and its key refuses a second one that did not wait for
 * the lock. Ask with the user row locked (`lockPeople`): a new password and a
 * removed way to sign in wait for that lock, or are seen here.
 * `receiptExists` reads the receipts, which are the sessions' to read.
 */
export async function checkReauth(
  tx: Database,
  userId: string,
  proof: ReauthProof,
  receiptExists: (tx: Database, id: string) => Promise<boolean>,
): Promise<{ refusal: ReauthRefusal } | { refusal: null; receiptId: string }> {
  if (proof.kind === "password") {
    const [user] = await tx
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, userId));
    return user?.passwordHash === proof.passwordHash
      ? { refusal: null, receiptId: randomUUID() }
      : { refusal: "sender_changed" };
  }
  const account = await sessionAccount(tx, {
    sessionId: proof.sessionId,
    userId,
  });
  if (!account) return { refusal: "sender_changed" };
  if (account.issuer !== proof.issuer || account.subject !== proof.subject) {
    return { refusal: "other_account" };
  }
  return (await receiptExists(tx, proof.confirmationId))
    ? { refusal: "already_used" }
    : { refusal: null, receiptId: proof.confirmationId };
}
