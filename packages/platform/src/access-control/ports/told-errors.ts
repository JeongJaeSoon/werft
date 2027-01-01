import type { ToldError } from "@werft-ai/contracts";

/** What Werft stopped in a session lately, as its agent was told of it. */
export interface ToldErrorStore {
  /** Told again within the session, the same error is kept once. */
  keep(
    attempt: { sessionId: string; attemptId: string },
    told: readonly ToldError[],
  ): Promise<void>;
  /**
   * For the attempt whose live egress token it is; false for any other. What
   * it was told of not reaching a `reached` host is taken away.
   */
  keepByToken(
    tokenHash: Uint8Array,
    told: readonly ToldError[],
    reached?: readonly string[],
  ): Promise<boolean>;
  /** The newest `max` of the attempt's last `sinceMs`, the newest last. */
  ofAttempt(
    attemptId: string,
    sinceMs: number,
    max?: number,
  ): Promise<ToldError[]>;
}
