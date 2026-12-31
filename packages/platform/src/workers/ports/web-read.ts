import type { EgressDestinationNetwork } from "@werft-ai/contracts";
import type { EgressForwardFinding } from "./egress-forward.ts";

/** The session and attempt a page is read for. */
export type WebReadCaller = { sessionId: string; attemptId: string };

/** What stands for one address, read for one attempt. */
export type WebReadFinding =
  /**
   * No session of the assistant's that the attempt still holds, or one whose
   * turn or workspace was stopped: nothing is read.
   */
  | { outcome: "stopped" }
  | {
      outcome: "found";
      /** What the owners' settings say of the address. */
      address: Exclude<
        EgressForwardFinding,
        { outcome: "invalid_token" | "stale" }
      >;
      /** The turn the attempt has open, which a refusal is put on. */
      turnId: number | null;
      /**
       * How the session came upon this very address: `met` is read as it is,
       * and of `ask` its person is asked first. Null for one it has not.
       */
      cameUp: "met" | "ask" | null;
    };

/** One page the proxy may read, as its token stands for it. */
export type WebReadPage = {
  sessionId: string;
  attemptId: string;
  address: string;
  network: EgressDestinationNetwork;
};

/** One call of the tool a person is asked about, as they were shown it. */
export type AllowedRead = { tool: string; inputHash: string };

export interface WebReadStore {
  /** `address` in `webAddressOf`'s spelling; `host` as a row keeps it. */
  find(
    caller: WebReadCaller,
    at: { address: string; host: string; port: number },
  ): Promise<WebReadFinding>;
  /** How the caller's session came upon the address, as `find` says it. */
  cameUp(caller: WebReadCaller, address: string): Promise<"met" | "ask" | null>;
  /**
   * Uses up the allow the session's person gave this very call; false when
   * there is none.
   */
  spendAllow(caller: WebReadCaller, call: AllowedRead): Promise<boolean>;
  /** Keeps the page under the token's hash for the proxy to ask for once. */
  issue(tokenHash: Uint8Array, page: WebReadPage): Promise<void>;
  /**
   * Gives the page to whoever holds the token, and to no one after. Null for
   * a token spent, run out or never made, and once `find` would say
   * `stopped`.
   */
  spend(tokenHash: Uint8Array): Promise<WebReadPage | null>;
  /**
   * Keeps the addresses a page led to. `ask`: the page may hold what the
   * assistant sent there, so its person is asked before one of them is read.
   */
  keepLinks(
    caller: WebReadCaller,
    addresses: readonly string[],
    as: "met" | "ask",
  ): Promise<void>;
}
