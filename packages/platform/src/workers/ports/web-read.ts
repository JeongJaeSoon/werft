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
      /** The session came upon this very address. */
      met: boolean;
    };

/** One page the proxy may read, as its token stands for it. */
export type WebReadPage = {
  sessionId: string;
  attemptId: string;
  address: string;
  network: EgressDestinationNetwork;
};

export interface WebReadStore {
  /** `address` in `webAddressOf`'s spelling; `host` as a row keeps it. */
  find(
    caller: WebReadCaller,
    at: { address: string; host: string; port: number },
  ): Promise<WebReadFinding>;
  /**
   * Keeps the page under the token's hash for the proxy to ask for once.
   * With `unmet`, the address is first kept as one the assistant wrote.
   */
  issue(
    tokenHash: Uint8Array,
    page: WebReadPage,
    options: { unmet: boolean },
  ): Promise<void>;
  /**
   * Gives the page to whoever holds the token, and to no one after. Null for
   * a token spent, run out or never made, and once `find` would say
   * `stopped`.
   */
  spend(tokenHash: Uint8Array): Promise<WebReadPage | null>;
  /**
   * Keeps the addresses a page led to. `asked` says the assistant had made
   * the page's own address, so what the page gives back of it is not kept.
   */
  keepLinks(
    caller: WebReadCaller,
    addresses: readonly string[],
    options: { asked: boolean },
  ): Promise<void>;
}
