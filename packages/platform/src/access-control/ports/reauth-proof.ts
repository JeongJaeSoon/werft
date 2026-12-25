/**
 * What showed that the person in a session is there now, for an action a
 * session alone may not do. The transaction that does the action reads it
 * again: either can stop being true while the request waits.
 */
export type ReauthProof =
  /** The hash their current password was just checked against. */
  | { kind: "password"; passwordHash: string }
  /**
   * The account that just signed in again at the provider. It has to be the
   * one the session was signed in with. It counts once: the receipt of what
   * it was used for takes `confirmationId` as its id (`reauthReceiptId`).
   */
  | {
      kind: "provider";
      sessionId: string;
      issuer: string;
      subject: string;
      confirmationId: string;
    };

/**
 * Why a proof does not hold. `sender_changed`: the password changed or the
 * session ended since. `other_account`: another account signed in than the
 * session's. `already_used`: something was done with this confirmation.
 */
export type ReauthRefusal = "sender_changed" | "other_account" | "already_used";
