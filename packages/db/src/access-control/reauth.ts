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
 * for that lock, or are seen here.
 */
async function reauthRefusal(
  tx: Database,
  userId: string,
  proof: ReauthProof,
  receiptExists: ReceiptWrites<never>["receiptExists"],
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

/** The receipts, which are the sessions' to read and write. */
type ReceiptWrites<Values> = {
  receiptExists(tx: Database, id: string): Promise<boolean>;
  insertRequestReceiptAs(
    tx: Database,
    id: string,
    values: Values,
  ): PromiseLike<unknown>;
};

/**
 * Does what a person proved themselves for, in the caller's transaction with
 * their user row locked (`lockPeople`). A confirmation at the provider is used
 * up by the receipt of what was done, which takes its id: so `act` hands the
 * receipt back with what it did, and one that says it did nothing leaves the
 * confirmation to be used. The key refuses a second receipt that did not wait
 * for the lock.
 */
export async function onceProven<Values, Done, Nothing>(
  tx: Database,
  person: { userId: string; proof: ReauthProof },
  receipts: ReceiptWrites<Values>,
  act: () => Promise<{ did: Done; receipt: Values } | { didNothing: Nothing }>,
): Promise<Done | Nothing | { outcome: ReauthRefusal }> {
  const { userId, proof } = person;
  const outcome = await reauthRefusal(
    tx,
    userId,
    proof,
    receipts.receiptExists,
  );
  if (outcome) return { outcome };
  const answer = await act();
  if ("didNothing" in answer) return answer.didNothing;
  await receipts.insertRequestReceiptAs(
    tx,
    proof.kind === "provider" ? proof.confirmationId : randomUUID(),
    answer.receipt,
  );
  return answer.did;
}
