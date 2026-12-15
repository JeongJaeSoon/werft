import type { EgressDestinationNetwork } from "@werft-ai/contracts";

declare const clientAddress: unique symbol;

/**
 * The proxy's peer in one spelling, the token's binding compared as is.
 * Only `egressClientAddressOf` makes one.
 */
export type EgressClientAddress = string & { readonly [clientAddress]: true };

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
      /**
       * Every entry for the address, to a proxy that holds them, when one
       * names methods or paths; absent when none does.
       */
      rules?: EgressEntryRule[];
    };

/** An entry as the proxy judges a request by it. */
export type EgressEntryRule = {
  kind: "allow" | "block";
  /** Null: every method. */
  methods: string[] | null;
  /** None: every path. */
  pathPatterns: string[];
};

export type EgressForwardRead = {
  /** Reads only: nothing is locked, nothing written. */
  find(input: {
    tokenHash: Uint8Array;
    host: string;
    port: number;
    /**
     * The asking proxy holds an entry's methods and paths. Without it an
     * address any entry narrows is unlisted.
     */
    entryRules: boolean;
  }): Promise<EgressForwardFinding>;
  /**
   * Whose attempt a live token is, with the turn it runs now and the
   * binding the token holds as stored; null when unknown, revoked or
   * expired. Reads only.
   */
  identity(input: {
    tokenHash: Uint8Array;
  }): Promise<EgressTokenIdentity | null>;
};

export type EgressTokenIdentity = {
  workspaceId: string | null;
  sessionId: string;
  attemptId: string;
  /** The public turn id: the running turn's place in its session. */
  turnSequence: number | null;
  agentId: string | null;
  binding: string | null;
};

/** What the token's source address finds: held to the first one that asked. */
export type EgressForwardBindFinding =
  /** The first question bound it here, or an earlier one did. */
  | { outcome: "held" }
  /** Bound to another address: the token is the attempt's no longer. */
  | { outcome: "moved"; first: EgressClientAddress }
  /** Unknown, revoked, expired, or a token of another purpose. */
  | { outcome: "gone" }
  /**
   * Waiting for its worker's own bind (`start`), which a question never
   * stands in for: nothing is bound and nothing opens.
   */
  | { outcome: "unbound" };

/**
 * Where a token was revoked: a question about host:port, or its worker's
 * bind at the attempt's start, which asks about none.
 */
export type EgressRevokeEntrance =
  | { via: "forward"; host: string; port: number }
  | { via: "start_bind" };

export type EgressForwardRevocation =
  | { revoked: true; attemptId: string; sessionId: string }
  /** Another question revoked it first, or it was revoked otherwise. */
  | { revoked: false };

export type EgressForwardBinding = {
  /**
   * Binds a token issued unbound to `client`, else compares the two; a token
   * waiting for its worker's own bind is left so (`unbound`).
   */
  bind(input: {
    tokenHash: Uint8Array;
    client: EgressClientAddress;
  }): Promise<EgressForwardBindFinding>;
  /**
   * The worker's own bind, before its engine holds the token: binds only a
   * token waiting for it, else compares as `bind` does. A token issued to
   * be bound by the first question is not bound here (`gone`).
   */
  start(input: {
    tokenHash: Uint8Array;
    client: EgressClientAddress;
  }): Promise<Exclude<EgressForwardBindFinding, { outcome: "unbound" }>>;
  /**
   * Revokes the token still bound to `first` and writes the receipt, in one
   * transaction; a question's host:port goes on the session's refused list
   * too.
   */
  revoke(input: {
    tokenHash: Uint8Array;
    first: EgressClientAddress;
    entrance: EgressRevokeEntrance;
  }): Promise<EgressForwardRevocation>;
};
