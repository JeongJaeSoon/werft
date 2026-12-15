/** Where a runtime token came from: given to a runtime that enrolled, or read from the API's launch environment. */
export type ConversationRuntimeTokenOrigin = "enrolled" | "env";

/** The seat the API's own runtime bearers stand for. */
export const ENV_RUNTIME_TOKEN_SEAT = "default";

/** A runtime token as the server tells it: never its text, nor its hash. */
export type ConversationRuntimeToken = {
  readonly id: string;
  readonly seat: string;
  readonly origin: ConversationRuntimeTokenOrigin;
};

/**
 * Whether `token` may act on a lease taken under the token `heldBy`: that
 * token alone. A lease that names no token, taken by an older API or by a
 * caller that named none, is open to a caller that names none and to an
 * `env` token, the bearers such a lease was taken under.
 */
export function holdsLease(
  heldBy: string | null,
  token: ConversationRuntimeToken | undefined,
): boolean {
  if (heldBy === null) return token === undefined || token.origin === "env";
  return token?.id === heldBy;
}

/**
 * Whether a new process asking under `token` succeeds the one that took a
 * lease under `heldBy`: a token of the same seat, the token itself included.
 * A lease that names no token is succeeded by a caller that names none and
 * by an `env` token.
 */
export function succeedsHolder(
  heldBy: Pick<ConversationRuntimeToken, "id" | "seat"> | null,
  token: ConversationRuntimeToken | undefined,
): boolean {
  if (heldBy === null) return token === undefined || token.origin === "env";
  return token?.seat === heldBy.seat;
}

/** What taking up the launch environment's bearers did. */
export type EnvRuntimeTokenAdoption = {
  /** Rows made for a bearer the table did not know. */
  readonly adopted: number;
  /** Env rows revoked as the environment no longer names them. */
  readonly revoked: number;
  /** Env rows made live again as the environment names them once more. */
  readonly restored: number;
  /** Bearers the environment names whose row was revoked for a reason: refused still. */
  readonly stillRevoked: number;
};

export interface ConversationRuntimeTokenStore {
  /**
   * Makes the launch environment's bearers, by hash, the `default` seat's
   * env tokens, and revokes every live env token it no longer names, so the
   * environment says which env bearers open the routes, as it always has.
   * Run once per start; of two APIs started on different values, the later
   * one's stand. A row revoked only because the environment stopped naming
   * it is live again once it names it again, as editing the environment and
   * starting again always did; a row revoked for a reason (an operator,
   * misuse, a new enrolment, a runtime that left) is never made live again.
   */
  adoptEnv(
    hashes: readonly Uint8Array[],
    now: Date,
  ): Promise<EnvRuntimeTokenAdoption>;
  /** The live token with this hash; an unknown and a revoked one are alike null. */
  byHash(hash: Uint8Array): Promise<ConversationRuntimeToken | null>;
}
