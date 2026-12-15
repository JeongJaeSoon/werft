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

/** What taking up the launch environment's bearers did. */
export type EnvRuntimeTokenAdoption = {
  /** Rows made for a bearer the table did not know. */
  readonly adopted: number;
  /** Env rows revoked as the environment no longer names them. */
  readonly revoked: number;
  /** Bearers the environment names whose row was revoked before: refused still. */
  readonly stillRevoked: number;
};

export interface ConversationRuntimeTokenStore {
  /**
   * Makes the launch environment's bearers, by hash, the `default` seat's
   * env tokens, and revokes every live env token it no longer names, so the
   * environment says which env bearers open the routes, as it always has.
   * Run once per start; of two APIs started on different values, the later
   * one's stand. A revoked row is never made live again.
   */
  adoptEnv(
    hashes: readonly Uint8Array[],
    now: Date,
  ): Promise<EnvRuntimeTokenAdoption>;
  /** The live token with this hash; an unknown and a revoked one are alike null. */
  byHash(hash: Uint8Array): Promise<ConversationRuntimeToken | null>;
}
