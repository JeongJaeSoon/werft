/**
 * What the forward proxy holds for each client connection, and for each
 * upstream address it dials for one (proxy.ts).
 */

import type { EntryRule } from "@werft-ai/system/entry-rules";
import type { Socket } from "bun";
import type { AccessCounter } from "./access-report.ts";
import type { Asked } from "./environment-witness.ts";
import type { EgressDecision } from "./policy.ts";
import type { Queue } from "./proxy-sockets.ts";
import type {
  BodyFramer,
  InspectedAuthority,
  ProxyRequest,
} from "./request.ts";
import type { Exchange } from "./request-ends.ts";
import type { ClientHelloCursor } from "./tls.ts";
import type { UnlistedOpen } from "./unlisted.ts";

/**
 * A CONNECT this proxy ends TLS on, because an entry for its address names
 * methods or paths, or an API connection has a key for it: every request read
 * inside is judged by `rules` and sent only to an address the CONNECT was
 * judged at (intercept.ts). With `opened.connection`, each is also asked
 * about.
 */
export type Inspected = InspectedAuthority & {
  rules: readonly EntryRule[];
  decision: Extract<EgressDecision, { allowed: true }>;
  opened: UnlistedOpen;
  /** The CONNECT's egress trace ID, for a refusal's report. */
  token: string | undefined;
  /** Its ClientHello named the authority, so the certificate was shown. */
  named: boolean;
  /** The handshake finished. */
  shaken: boolean;
  /** A handshake that failed has been told once. */
  failed: boolean;
  /** The upstream addresses the workspace's watch already stands on. */
  settled: Set<string>;
  /** Names the upstream connections kept for this connection alone. */
  id: number;
};

/** The one thing a test needs to hold open: how an upstream is dialled. */
export type UpstreamDialer = (options: {
  hostname: string;
  port: number;
  socket: NonNullable<Parameters<typeof Bun.connect<undefined>>[0]>["socket"];
  /** An inspected connection's upstream: TLS, verified for this name. */
  tls?: { serverName: string };
}) => Promise<Socket<undefined>>;

/** The line a request stands in: the control API's, or all other work's. */
export type Lane = "work" | "control";

/**
 * The control line when the proxy would dial the gateway for the request: the
 * host and port it hands the policy and then connects to, so nothing but a
 * call to the control API can stand there.
 */
export const laneOfRequests =
  (gateway: { host: string; port: number } | undefined) =>
  (request: ProxyRequest): Lane =>
    gateway !== undefined &&
    request.kind === "forward" &&
    request.inspected !== true &&
    request.host === gateway.host &&
    request.port === gateway.port
      ? "control"
      : "work";

export type EgressProxyServer = {
  readonly port: number;
  /** Bytes queued for slow peers on open connections; high when waits grow. */
  queuedBytes(): number;
  /**
   * Connections that found their line full, stood in it and were served,
   * by line, and the longest any of them stood.
   */
  stood(): Record<Lane, { connections: number; longestMs: number }>;
  /**
   * Takes no new connection and reads no further request; resolves once every
   * client connection has ended.
   */
  drain(): Promise<void>;
  /** Client connections open now. */
  open(): number;
  stop(): void;
};

/** Methods an upstream handles twice as it handles once. */
const IDEMPOTENT_METHODS: ReadonlySet<string> = new Set([
  "GET",
  "HEAD",
  "PUT",
  "DELETE",
  "OPTIONS",
]);

/**
 * Whether a forwarded request whose kept upstream connection closed before a
 * byte of an answer may be sent again down a new one: an idempotent method to
 * the control API. A POST may have been handled already, and among other
 * work's requests the proxy cannot tell a model call or a billed one by its
 * destination, so neither is sent twice; the control API serves neither.
 */
export function resendable(head: string, lane: Lane): boolean {
  const method = head.slice(0, head.indexOf(" "));
  return lane === "control" && IDEMPOTENT_METHODS.has(method);
}

/**
 * One dialled address. Until `adopt` names it the tunnel's upstream, its
 * handlers touch nothing on the client: what the upstream sends first is
 * held here, and a hold past the cap only pauses this socket. The client's
 * queues and stall timer belong to the attempt that won, and to it alone.
 */
export type UpstreamAttempt = {
  socket: Socket<undefined>;
  /** A connection an earlier exchange left open, not one dialled now. */
  kept: boolean;
  /** Wires the attempt into the client and delivers what it held. */
  adopt(): void;
  /** Discards what it held and closes it; the client never hears of it. */
  abandon(): void;
};

export type ClientState = {
  /**
   * A forwarded request's body, counted so nothing past it reaches the
   * upstream; null for a tunnel, whose bytes are TLS.
   */
  body: BodyFramer | null;
  buffer: Uint8Array;
  /** Bytes past the request have been seen, and said so once. */
  discarding: boolean;
  /** The upstream is done; end the client once its queue has drained. */
  closeWhenDrained: boolean;
  /**
   * The exchange is over and the connection is kept; read the next request
   * once the client has been written everything it is owed.
   */
  reuseWhenDrained: boolean;
  /** The forwarded request in flight asked to keep the connection. */
  keepAlive: boolean;
  /** An exchange has finished on this connection and it was kept. */
  reused: boolean;
  /** Gives back the slot this connection holds; null while it holds none. */
  slot: (() => void) | null;
  /** The line it stands in, or holds its slot in. */
  lane: Lane;
  /**
   * A request read while the connection stood in line, with what came
   * behind its head: served once the slot comes.
   */
  held: { request: ProxyRequest; rest: Uint8Array } | null;
  /** An outbound attempt for this client is in flight. */
  dispatching: boolean;
  /** The client went away mid-dispatch; free its slot once that finishes. */
  releaseDeferred: boolean;
  /**
   * Read from the client before the tunnel was open: while the upstream
   * connection was still opening, and then while the ClientHello was being
   * judged. Nothing here reaches the upstream until that verdict.
   */
  early: Uint8Array[];
  earlyBytes: number;
  headTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * The ClientHello as received so far, in one buffer sized to the cap, so
   * that a client dripping it a byte at a time costs one copy per byte and
   * not a fresh copy of everything before it.
   */
  hello: Uint8Array | null;
  helloBytes: number;
  /** Where the last incomplete parse stopped, so no record is walked twice. */
  helloCursor: ClientHelloCursor | undefined;
  /** Armed while a CONNECT client owes us its ClientHello. */
  helloTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * The wait for a slot under way: aborted when the client goes or moves to
   * the other line, which gives its place in this one back at once.
   */
  wait: AbortController | null;
  /**
   * "waiting": not yet given a slot; what it sends is held. Its head is read
   * for the line it belongs in and for nothing else: it is judged only once
   * it is given a slot.
   */
  phase: "waiting" | "head" | "connecting" | "inspecting" | "piping" | "closed";
  waitingSince: number;
  /** The CONNECT authority the ClientHello's server name is held to. */
  tunnelHost: string | null;
  /** Set once this proxy ends the connection's TLS itself. */
  inspect: Inspected | null;
  remote: string;
  /** Armed while a queue sits over its cap; a peer that never drains dies. */
  stallTimer: ReturnType<typeof setTimeout> | undefined;
  /** Queue depth when the current deadline was armed, to measure progress. */
  stallBytes: number;
  /** Bytes owed to the client; flushed from the client's own drain. */
  toClient: Queue;
  /** Bytes owed to the upstream; flushed from the upstream's drain. */
  toUpstream: Queue;
  /**
   * What a kept upstream connection has been handed of the request, until
   * its answer starts; null when the request cannot be sent again.
   */
  resend: Queue | null;
  upstream: Socket<undefined> | null;
  /** Counts the bytes of the exchange in flight; null when it is not counted. */
  access: AccessCounter | null;
  /** The request under way, for what was not passed; null between two. */
  asked: Asked | null;
  /** The API connection request in flight, until its end is told. */
  exchange: Exchange | null;
};

/** A connection just opened, in no line yet. */
export function newClient(remote: string): ClientState {
  return {
    body: null,
    buffer: new Uint8Array(0),
    discarding: false,
    closeWhenDrained: false,
    reuseWhenDrained: false,
    keepAlive: false,
    reused: false,
    slot: null,
    lane: "work",
    held: null,
    dispatching: false,
    early: [],
    earlyBytes: 0,
    headTimer: undefined,
    hello: null,
    helloBytes: 0,
    helloCursor: undefined,
    helloTimer: undefined,
    wait: null,
    phase: "waiting",
    releaseDeferred: false,
    remote,
    stallBytes: 0,
    stallTimer: undefined,
    toClient: { bytes: 0, chunks: [] },
    toUpstream: { bytes: 0, chunks: [] },
    resend: null,
    tunnelHost: null,
    inspect: null,
    upstream: null,
    access: null,
    asked: null,
    exchange: null,
    waitingSince: performance.now(),
  };
}

/** What the connection's two queues hold together, in bytes. */
export function owed(state: ClientState): number {
  return state.toClient.bytes + state.toUpstream.bytes;
}

/** The upstream was handed the whole request and nothing past it. */
export function requestDelivered(state: ClientState): boolean {
  return (
    !state.dispatching &&
    state.early.length === 0 &&
    state.toUpstream.chunks.length === 0 &&
    (state.body?.complete ?? false)
  );
}

export function clearStallTimer(state: ClientState): void {
  if (state.stallTimer === undefined) return;
  clearTimeout(state.stallTimer);
  state.stallTimer = undefined;
}

export function clearHelloTimer(state: ClientState): void {
  if (state.helloTimer === undefined) return;
  clearTimeout(state.helloTimer);
  state.helloTimer = undefined;
}

export function clearHeadTimer(state: ClientState): void {
  if (state.headTimer === undefined) return;
  clearTimeout(state.headTimer);
  state.headTimer = undefined;
}
