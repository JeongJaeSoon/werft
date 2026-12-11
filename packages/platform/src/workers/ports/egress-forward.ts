import type { EgressDestinationNetwork } from "@werft-ai/contracts";

/**
 * What the egress proxy's question about one destination finds: whose
 * attempt its `egress_report` token is, and the row of that attempt's
 * workspace for the host and port, the agent's own before the workspace's.
 */
export type EgressForwardFinding =
  /** Unknown, revoked, expired, or a token of another purpose. */
  | { outcome: "invalid_token" }
  /** The attempt ended, lost its lease, or no longer holds its session. */
  | { outcome: "stale" }
  /** No row for the session's agent or its workspace. */
  | { outcome: "unlisted" }
  | {
      outcome: "listed";
      workspaceId: string;
      network: EgressDestinationNetwork;
    };

export type EgressForwardRead = {
  /** Reads only: nothing is locked, nothing written. */
  find(input: {
    tokenHash: Uint8Array;
    host: string;
    port: number;
  }): Promise<EgressForwardFinding>;
};
