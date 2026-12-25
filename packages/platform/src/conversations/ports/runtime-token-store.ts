/** Where a runtime token came from: given to a runtime that enrolled, or read from the launch environment of an API before v0.6.19, which opens nothing now. */
export type ConversationRuntimeTokenOrigin = "enrolled" | "env";

/** A runtime token as the server tells it: never its text, nor its hash. */
export type ConversationRuntimeToken = {
  readonly id: string;
  readonly seat: string;
  readonly origin: ConversationRuntimeTokenOrigin;
};

/**
 * Whether `token` may act on a lease taken under the token `heldBy`: that
 * token alone. A lease that names no token is open to a caller that names none.
 */
export function holdsLease(
  heldBy: string | null,
  token: ConversationRuntimeToken | undefined,
): boolean {
  return (token?.id ?? null) === heldBy;
}

/**
 * Whether a new process asking under `token` succeeds the one that took a
 * lease under `heldBy`: a token of the same seat, the token itself included.
 * A lease that names no token is succeeded by a caller that names none.
 */
export function succeedsHolder(
  heldBy: Pick<ConversationRuntimeToken, "id" | "seat"> | null,
  token: ConversationRuntimeToken | undefined,
): boolean {
  return token?.seat === heldBy?.seat;
}

/**
 * Why a token was taken back: its seat enrolled again, its runtime left, an
 * operator revoked it, or another process than its own used it.
 */
export type ConversationRuntimeRevokeReason =
  | "reenrolled"
  | "left"
  | "operator"
  | "misuse";

/** How a runtime proved it may enrol: a Pod's signed token, or the socket. */
export type ConversationRuntimeEnrolledVia = "kubernetes" | "socket";

/** A live token as a bearer names it, with the one process it was given to. */
export type ConversationRuntimeBearer = ConversationRuntimeToken & {
  /** Null for an env token. */
  readonly runtimeId: string | null;
};

/** Everything the table keeps of a token but its hash. */
export type ConversationRuntimeTokenRecord = ConversationRuntimeBearer & {
  readonly enrolledVia: ConversationRuntimeEnrolledVia | null;
  readonly podUid: string | null;
  readonly createdAt: Date;
  readonly firstUsedAt: Date | null;
  readonly turnsAtOnce: number | null;
  readonly reportedAt: Date | null;
  readonly revokedAt: Date | null;
  readonly revokeReason: ConversationRuntimeRevokeReason | null;
};

/** The admin revoking a token in the console, and the receipt it leaves. */
export type ConversationRuntimeRevokeAudit = {
  readonly userId: string;
  readonly workspaceId: string;
  readonly receiptId: string;
  readonly requestId: string;
};

/** A token taken back, with the turns it held: each ended `lease_expired`. */
export type ConversationRuntimeRevocation = {
  readonly token: ConversationRuntimeTokenRecord;
  readonly endedTurnIds: readonly string[];
};

export type ConversationRuntimeEnrollment =
  | {
      readonly outcome: "enrolled";
      readonly token: ConversationRuntimeTokenRecord;
      /** The seat's tokens this one pushed out, as they were, and their turns. */
      readonly replaced: readonly ConversationRuntimeRevocation[];
    }
  /** An operator revoked this Pod, or this hostname: it enrols no more. */
  | { readonly outcome: "seat_revoked" };

export interface ConversationRuntimeTokenStore {
  /**
   * Takes back every env token still live, with no reason: an API from before
   * v0.6.19 rolled back to makes such a row live again.
   */
  revokeEnv(now: Date): Promise<void>;
  /** The live token a runtime enrolled for with this hash; null for any other. */
  byHash(hash: Uint8Array): Promise<ConversationRuntimeBearer | null>;
  /**
   * Gives `seat` a token for `runtimeId`, in one transaction with taking
   * back every live token the seat had (`reenrolled`) and ending the turns
   * each held: the later enrolment wins, and a seat has one live token.
   * Other seats keep theirs.
   */
  enroll(input: {
    tokenHash: Uint8Array;
    seat: string;
    runtimeId: string;
    via:
      | { readonly kind: "kubernetes"; readonly podUid: string }
      | { readonly kind: "socket" };
    now: Date;
  }): Promise<ConversationRuntimeEnrollment>;
  /**
   * Takes a live token back, that one alone, and ends the turns it holds,
   * in one transaction; null for an unknown one and one taken back already.
   * With `audit` its receipt is written with it.
   */
  revoke(input: {
    id: string;
    reason: ConversationRuntimeRevokeReason;
    now: Date;
    audit?: ConversationRuntimeRevokeAudit;
  }): Promise<ConversationRuntimeRevocation | null>;
  /**
   * Notes that the token's runtime asked for a turn at `now`: when it was
   * last used, when first, and what it says it runs at once when it says.
   */
  used(input: { id: string; now: Date; turnsAtOnce?: number }): Promise<void>;
  /**
   * Forgets a token taken back, with a receipt. `live`: it has to be revoked
   * first. `holds_turns`: a turn leased under it has not ended yet.
   */
  remove(input: { id: string; audit: ConversationRuntimeRevokeAudit }): Promise<
    | {
        readonly outcome: "removed";
        readonly token: ConversationRuntimeTokenRecord;
      }
    | { readonly outcome: "unknown" | "live" | "holds_turns" }
  >;
  /**
   * Removes the Kubernetes enrolments that have not asked since `before` and
   * hold no turn, ending them, with a receipt each. One an operator revoked,
   * or one revoked as a copy was used, stays.
   */
  forgetSilent(before: Date): Promise<ConversationRuntimeToken[]>;
  /** Every token: live ones first, then the newest. */
  list(): Promise<ConversationRuntimeTokenRecord[]>;
}
