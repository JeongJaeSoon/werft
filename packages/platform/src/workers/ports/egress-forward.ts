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
  /** No allow for the session's agent or its workspace, or `blocked`: an admin's block row shuts it. */
  | { outcome: "unlisted"; blocked?: true }
  | {
      outcome: "listed";
      workspaceId: string;
      network: EgressDestinationNetwork;
      /**
       * Every entry for the address, to a proxy that holds them, when one
       * names methods or paths; absent when none does.
       */
      rules?: EgressEntryRule[];
      /**
       * The wildcard row's host (`*.example.com`) when no row for the
       * exact host allowed it, or `ALLOWED_BY_PUBLIC_WEB_READ` when no row
       * did; absent otherwise.
       */
      allowedBy?: string;
      /**
       * The headers the agent's API connections to the address put a key in,
       * to a proxy that asks about each of its requests; absent with none.
       */
      connectionHeaders?: string[];
      /**
       * An API connection alone opened it: no row names it, so it opens no
       * model connection's endpoint.
       */
      connectionOnly?: true;
      /**
       * What the exact host's allows open on their own, with no wildcard's
       * allow added; present when both kinds of row allow the address.
       */
      exact?: {
        network: EgressDestinationNetwork;
        rules?: EgressEntryRule[];
      };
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
    /**
     * The asking proxy asks about each request to an API connection's
     * address. Only with `entryRules`.
     */
    apiConnections?: boolean;
  }): Promise<EgressForwardFinding>;
  /**
   * Whose attempt a live token is, with the turn it runs now and the
   * binding the token holds as stored; null when unknown, revoked or
   * expired. Reads only.
   */
  identity(input: {
    tokenHash: Uint8Array;
  }): Promise<EgressTokenIdentity | null>;
  /**
   * The attempts whose live `egress_report` token is bound to `client`, for
   * a request that carries no token: only as many as it takes to tell one
   * from several, so at most two. An address handed on to a new worker
   * before the old one's token is revoked has two; none is chosen. No order
   * is promised. Reads only.
   */
  boundAt(input: {
    client: EgressClientAddress;
  }): Promise<EgressBoundAttempt[]>;
};

export type EgressBoundAttempt = {
  sessionId: string;
  attemptId: string;
  /** The attempt still holds its session, as `find` judges it. */
  holds: boolean;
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

/**
 * What marking the attempt's open turn found: `marked`, by this question or
 * an earlier one of the turn; `no_turn`, the attempt has no turn open (it is
 * starting, or between turns); `stale`, the attempt no longer holds its
 * session, and nothing was written.
 */
export type EgressForwardMarkOutcome = "marked" | "no_turn" | "stale";

/**
 * The record a turn keeps once a call was let out to an address its
 * workspace allows while it was its attempt's open turn: what such a call did
 * outside is known to no one here, so a turn cut off after one is not a turn
 * that touched nothing. Written before the allow is answered, once a turn,
 * under the attempt's fence.
 */
export type EgressForwardMark = {
  mark(input: {
    sessionId: string;
    attemptId: string;
  }): Promise<EgressForwardMarkOutcome>;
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
