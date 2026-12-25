import { randomUUID } from "node:crypto";
import type {
  LinkProof,
  ReauthMethod,
  ReauthProof,
  ReauthRefusal,
} from "@werft-ai/platform";
import { and, eq, inArray, notExists, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  loginMethods,
  loginProviders,
  receipts,
  users,
  webSessions,
  workspaces,
} from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { liveOf } from "./login-sessions.ts";

/**
 * Whether a way to sign in confirms its person. A row that does not say does,
 * unless it was connected by address alone: the receipt of such a link, made
 * in the same transaction and so at the same time, says it was.
 */
export const confirmsPerson = (db: Database) => {
  const linkedByAddress = db
    .select({ id: receipts.id })
    .from(receipts)
    .where(
      and(
        inArray(
          receipts.ownerId,
          db.select({ id: sql`${workspaces.id}::text` }).from(workspaces),
        ),
        eq(receipts.createdAt, loginMethods.createdAt),
        eq(receipts.operation, "link_login_method"),
        sql`${receipts.result}->>'login_method_id' = ${loginMethods.id}::text`,
        sql`${receipts.result}->>'via' = 'verified_email'`,
      ),
    );
  return sql<boolean>`coalesce(${loginMethods.confirmed}, ${notExists(linkedByAddress)})`;
};

/** The provider account a live session was signed in with. */
async function sessionAccount(
  db: Database,
  input: { sessionId: string; userId: string },
) {
  const [row] = await db
    .select({
      issuer: loginMethods.issuer,
      subject: loginMethods.subject,
      confirmed: confirmsPerson(db),
    })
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
  if (!provider) return null;
  const { confirmed } = account;
  return { kind: "provider", providerId: provider.id, confirmed };
}

type ReceiptExists = (tx: Database, id: string) => Promise<boolean>;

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
  receiptExists: ReceiptExists,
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
  if (await receiptExists(tx, proof.confirmationId)) return "already_used";
  return account.confirmed ? null : "method_unconfirmed";
}

/**
 * The same for connecting one more way to sign in. Whoever cannot be
 * confirmed may still connect it, but not as confirmed: neither from a
 * provider that did not say when they signed in, nor from a way to sign in
 * that is unconfirmed itself.
 */
export async function linkProofHolds(
  tx: Database,
  userId: string,
  proof: LinkProof,
  receiptExists: ReceiptExists,
): Promise<{ refusal: ReauthRefusal } | { refusal: null; confirmed: boolean }> {
  if (proof.kind === "password_entered") {
    return { refusal: null, confirmed: true };
  }
  const refusal = await reauthRefusal(tx, userId, proof, receiptExists);
  if (refusal === "method_unconfirmed") {
    return { refusal: null, confirmed: false };
  }
  return refusal ? { refusal } : { refusal, confirmed: proof.timed };
}

/**
 * The id the receipt of an action takes, written in the transaction that
 * asked whether the proof holds: a confirmation at the provider is used up by
 * it, and the key refuses a second one that did not wait for the lock.
 */
export function reauthReceiptId(proof: ReauthProof | LinkProof): string {
  return proof.kind === "provider" ? proof.confirmationId : randomUUID();
}
