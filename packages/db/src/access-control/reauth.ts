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
 * Why the proof no longer holds; null when it does. Ask with the user row
 * locked (`lockPeople`): a new password and a removed way to sign in wait
 * for that lock, or are seen here. `receiptExists` reads the receipts, which
 * are the sessions' to read: a confirmation with one was used.
 */
export async function reauthRefusal(
  tx: Database,
  userId: string,
  proof: ReauthProof,
  receiptExists: (tx: Database, id: string) => Promise<boolean>,
): Promise<ReauthRefusal | null> {
  if (proof.kind === "password") {
    const [user] = await tx
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, userId));
    return user?.passwordHash === proof.passwordHash ? null : "sender_changed";
  }
  const account = await sessionAccount(tx, {
    sessionId: proof.sessionId,
    userId,
  });
  if (!account) return "sender_changed";
  if (account.issuer !== proof.issuer || account.subject !== proof.subject) {
    return "other_account";
  }
  return (await receiptExists(tx, proof.confirmationId))
    ? "already_used"
    : null;
}

/**
 * The id the receipt of an action takes, written in the transaction that
 * asked `reauthRefusal`: a confirmation at the provider is used up by it, and
 * the key refuses a second one that did not wait for the lock.
 */
export function reauthReceiptId(proof: ReauthProof): string {
  return proof.kind === "provider" ? proof.confirmationId : randomUUID();
}
