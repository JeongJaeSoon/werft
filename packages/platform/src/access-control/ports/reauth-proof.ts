/**
 * What showed that the person in a session is there now, for an action a
 * session alone may not do. The transaction that does the action reads it
 * again: either can stop being true while the request waits.
 */
export type ReauthProof =
  /** The hash their current password was just checked against. */
  { kind: "password"; passwordHash: string } | ProviderProof;

/**
 * The account that just signed in again at the provider. It has to be the
 * one the session was signed in with. It counts once: the receipt of what
 * it was used for takes `confirmationId` as its id (`reauthReceiptId`).
 */
export type ProviderProof = {
  kind: "provider";
  sessionId: string;
  issuer: string;
  subject: string;
  confirmationId: string;
};

/**
 * What a person showed before they left to connect one more way to sign in.
 * Their browser carries it, sealed, until they are back: no hash is in it.
 */
export type LinkProof =
  /** Their current password. Setting a new one ends the session. */
  | { kind: "password_entered" }
  /**
   * `timed`: whether the provider said when they signed in. One that does not
   * still lets them connect the new one, unconfirmed.
   */
  | (ProviderProof & { timed: boolean });

/**
 * Why a proof does not hold. `sender_changed`: the password changed or the
 * session ended since. `other_account`: another account signed in than the
 * session's. `already_used`: something was done with this confirmation.
 * `method_unconfirmed`: the session was signed in with a way to sign in that
 * was connected unconfirmed.
 */
export type ReauthRefusal =
  | "sender_changed"
  | "other_account"
  | "already_used"
  | "method_unconfirmed";
