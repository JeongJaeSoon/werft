import { randomUUID } from "node:crypto";
import type {
  LinkProof,
  ReauthMethod,
  ReauthProof,
  ReauthRefusal,
} from "@werft-ai/platform";
import { and, eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { loginMethods, loginProviders, users, webSessions } from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { liveOf } from "./login-sessions.ts";
import { confirmsPerson } from "./login-settings.ts";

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
 * for that lock, or are seen here.
 */
async function reauthRefusal(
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

/** The receipts, which are the sessions' to read and write. */
type ReceiptWrites<Values> = {
  receiptExists: ReceiptExists;
  insertRequestReceiptAs(
    tx: Database,
    id: string,
    values: Values,
  ): PromiseLike<unknown>;
};

/**
 * Does what a person proved themselves for, in the caller's transaction with
 * their user row locked (`lockPeople`). `act` answers with the receipt of what
 * was done, which takes the proof's id (`reauthReceiptId`), or with null when
 * it did nothing and a confirmation may still be used.
 */
export async function onceProven<Outcome extends string, Values>(
  tx: Database,
  person: { userId: string; proof: ReauthProof },
  receipts: ReceiptWrites<Values>,
  act: () => Promise<{ outcome: Outcome; receipt: Values | null }>,
): Promise<{ outcome: Outcome | ReauthRefusal }> {
  const { userId, proof } = person;
  const refusal = await reauthRefusal(
    tx,
    userId,
    proof,
    receipts.receiptExists,
  );
  if (refusal) return { outcome: refusal };
  const { outcome, receipt } = await act();
  if (receipt !== null) {
    await receipts.insertRequestReceiptAs(tx, reauthReceiptId(proof), receipt);
  }
  return { outcome };
}
