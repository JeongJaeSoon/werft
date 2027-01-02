import type { AccessCounts } from "./access-report.ts";
import type { WaitRoom } from "./admission.ts";
import type { ConnectionRequests } from "./connection-request.ts";
import type { EgressDenial } from "./denial-report.ts";
import type { EgressWho } from "./egress-identity.ts";
import type { EnvironmentFiles } from "./environment-files.ts";
import type { RefusalJournal } from "./environment-witness.ts";
import type { ForwardAllow } from "./forward-allow.ts";
import type { LeafCerts } from "./leaf-certs.ts";
import type { ProxyLogger } from "./logger.ts";
import type { ConnectionsFrom } from "./open-files.ts";
import type {
  EgressDestination,
  EgressPolicy,
  EgressResolver,
} from "./policy.ts";
import type { UpstreamDialer } from "./proxy-state.ts";
import type { RequestEnds } from "./request-ends.ts";
import type { TellAgent } from "./told-report.ts";

export type EgressProxyOptions = {
  connectTimeoutMs?: number;
  /** The budget for one request's lookup and connect attempts together. */
  dispatchTimeoutMs?: number;
  /** How long a client may take to finish its request head. */
  headTimeoutMs?: number;
  /** How long a CONNECT client may take to finish its TLS ClientHello. */
  handshakeTimeoutMs?: number;
  /**
   * The control API workers call, the worker gateway. A request forwarded
   * there stands in the control line: it is given a place whatever other
   * work holds, counted per client apart from that work. A CONNECT to it is
   * a tunnel like any other. Unset, every request stands in the one line.
   */
  gateway?: EgressDestination;
  hostname?: string;
  logger?: ProxyLogger;
  /** Bytes a slow peer may leave queued before the proxy stops reading. */
  maxBufferedBytes?: number;
  /**
   * Connections worked on at once, calls to the gateway apart. A quarter of
   * the file descriptors this process may open when unset (open-files.ts).
   */
  maxConnections?: number;
  /** What set `maxConnections`, for the start log; the descriptors when unset. */
  connectionsFrom?: ConnectionsFrom;
  /** Bytes they may take together, a tunnel's each, or they wait (open-files.ts); unset, not counted. */
  connectionRoomBytes?: number;
  /**
   * From one client, in each line: one worker cannot take every slot. Those
   * past it wait, counted in the wait room.
   */
  maxConnectionsPerClient?: number;
  /**
   * Both lines' wait room, `maxConnections` in size unless given; main gives
   * the one the credential routes wait in too (open-files.ts).
   */
  waitRoom?: WaitRoom;
  /**
   * Bytes all connections' queues together may hold. Past it nothing is
   * refused: a peer's bytes that cannot be written at once are queued and
   * the proxy stops reading their sender until that queue has drained, as
   * it does for one queue past `maxBufferedBytes`.
   */
  queueRoomBytes?: number;
  policy: EgressPolicy;
  port?: number;
  /**
   * This proxy's own addresses, read at every dispatch: a destination that
   * resolves to one is refused whatever the lists say. Every interface by
   * default, loopback among them: nothing is behind them but this proxy's
   * own listeners.
   */
  selfAddresses?: () => readonly string[];
  /**
   * Told of each destination refused as not allowlisted, when the request
   * carried an egress trace ID. Called with the refusal's answer; it
   * must not throw or wait.
   */
  reportDenial?: (denial: EgressDenial) => void;
  /** Where every refusal is noted, by who asked; nowhere when absent. */
  refusals?: RefusalJournal;
  /** Sends a repository's preparation's requests; unset, they are refused. */
  environmentFiles?: EnvironmentFiles;
  /** Where what a refusal told an agent is kept; nowhere when absent. */
  tellAgent?: TellAgent;
  /** Asked about such a destination first (unlisted.ts); unset, it is not. */
  forwardAllow?: ForwardAllow;
  /**
   * How a request the authorizer gave no answer about is held: for how long
   * and the waits between asks.
   */
  undecidedHold?: { ms?: number; backoffMs?: readonly number[] };
  /**
   * The certificates a tunnel's TLS is ended with where an entry for its
   * address names methods or paths (intercept.ts); unset, such a tunnel is
   * refused.
   */
  leaves?: LeafCerts;
  /**
   * Asked about each request on a connection to an API connection's address
   * (connection-request.ts); unset, such a request is refused.
   */
  connectionRequests?: ConnectionRequests;
  /** Whose attempt an allowed line names (egress-identity.ts); unset, no one's. */
  who?: EgressWho;
  /**
   * Counts each exchange to an address the workspace allows, for the token
   * it carried (access-report.ts); unset, none is.
   */
  access?: AccessCounts;
  /** Told how each API connection request ended (request-ends.ts). */
  ends?: RequestEnds;
  /** How long a queue may stay over `maxBufferedBytes` before the drop. */
  stallTimeoutMs?: number;
  /** How long an idle upstream connection is kept for reuse. */
  upstreamIdleMs?: number;
  /** Injected by tests; production waits `TUNNEL_TAKEN_MS`. */
  tunnelTaken?: () => Promise<unknown>;
  /** Injected by tests; production dials with Bun. */
  connect?: UpstreamDialer;
  /** Injected by tests; production resolves through the OS. */
  resolve?: EgressResolver;
};
