import type { Socket, TCPSocketListener } from "bun";
import type { AccessCounts } from "./access-report.ts";
import { interfaceAddresses, ownAddress } from "./address-report.ts";
import { createAdmission, createWaitRoom, type WaitRoom } from "./admission.ts";
import type { ConnectionRequests } from "./connection-request.ts";
import { withDeadline } from "./deadline.ts";
import { type EgressDenial, reportTokenOf } from "./denial-report.ts";
import { createEgressLines, type EgressWho } from "./egress-identity.ts";
import type { ForwardAllow } from "./forward-allow.ts";
import {
  absorbHello,
  createHelloGate,
  createInterceptor,
  dialVerified,
  INSPECTED_EXTRA_BYTES,
} from "./intercept.ts";
import type { LeafCerts } from "./leaf-certs.ts";
import { createListedMark } from "./listed-mark.ts";
import type { ProxyLogger } from "./logger.ts";
import { createProxyLogger } from "./logger.ts";
import { messageOf } from "./message-of.ts";
import {
  type ConnectionsFrom,
  connectionsFor,
  openFileLimitAtStart,
  TUNNEL_BYTES,
} from "./open-files.ts";
import {
  decideEgress,
  type EgressDestination,
  type EgressPolicy,
  type EgressResolver,
  NOT_ALLOWLISTED,
  normalizeHost,
  systemResolver,
} from "./policy.ts";
import {
  concat,
  flush,
  push,
  type Queue,
  startReading,
  stopReading,
} from "./proxy-sockets.ts";
import type {
  ClientState,
  EgressProxyServer,
  Lane,
  UpstreamAttempt,
  UpstreamDialer,
} from "./proxy-state.ts";
import {
  clearHeadTimer,
  clearHelloTimer,
  clearStallTimer,
  owed,
  resendable,
} from "./proxy-state.ts";
import {
  describe,
  loggedHost,
  plainReply,
  refusalWords,
  reportable,
} from "./proxy-words.ts";
import { createBodyFramer, type ProxyRequest, takeRequest } from "./request.ts";
import { createResponseRewriter, type ResponseRewriter } from "./response.ts";
import { MAX_CLIENT_HELLO_BYTES } from "./tls.ts";
import { createUnlisted, type UnlistedOpen } from "./unlisted.ts";
import { createUpstreamPool, type UpstreamHandlers } from "./upstream-pool.ts";

/**
 * A forward proxy that speaks exactly two things: `CONNECT host:port` for
 * TLS, and absolute-form HTTP for the plaintext gateway. Everything else is
 * refused, because everything else is a way to be surprised.
 *
 * A CONNECT tunnel carries TLS and nothing else: the first bytes the client
 * sends through it must be a ClientHello whose server name is the authority
 * the proxy judged. On a shared CDN edge the authority alone binds nothing —
 * the same address serves every name behind it — so the name in the
 * handshake is what the allowlist is really held to.
 *
 * It is the only member of the worker network that can route off it, so the
 * allowlist it enforces is the whole of a worker's reachable world — and one
 * worker must not be able to take that route away from the others, which is
 * what the per-client cap and the head deadline are for.
 *
 * A worker's calls to the control API (its heartbeat, its polls, the end of
 * a turn) stand in a line of their own, so that every tunnel and download
 * the workers hold cannot keep a heartbeat waiting until its lease is lost.
 * Which line a request stands in is read off the destination the proxy
 * itself would dial for it, never off anything the client says about it.
 */

export type { EgressProxyServer, Lane };
export { systemResolver };

export const DEFAULT_PROXY_PORT = 3128;
const MAX_HEAD_BYTES = 16 * 1024;
const DEFAULT_MAX_BUFFERED_BYTES = 4 * 1024 * 1024;
const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
/**
 * The whole of one dispatch: the name lookup plus every connect attempt. It
 * bounds how long a client can hold its slot, which matters because the slot
 * is only returned once the dispatch settles — an OS resolver that never
 * answers would otherwise retire the slot for good.
 */
const DEFAULT_DISPATCH_TIMEOUT_MS = 20_000;
const DEFAULT_HEAD_TIMEOUT_MS = 15_000;
/**
 * How long a CONNECT client has, after `200`, to finish its ClientHello.
 * Past its request head nothing else reaps a connection, so a client that
 * takes the tunnel and never speaks would otherwise hold its slot for good.
 */
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 15_000;
/**
 * How long a peer may leave a queue over its cap before the pair is dropped.
 * Pausing the fast side answers a peer that is merely slow; this answers one
 * that has stopped reading altogether, which nothing else reaps once the
 * connection is past its head.
 */
const DEFAULT_STALL_TIMEOUT_MS = 30_000;
/**
 * What every connection's queues together may hold when nobody says: the
 * memory the body rooms are solved beside (request-bodies.ts).
 */
const DEFAULT_QUEUE_ROOM_BYTES = 2048 * 1024 * 1024;
const DEFAULT_MAX_CONNECTIONS_PER_CLIENT = 32;
/** A destination resolving to more addresses than this is not tried further. */
const MAX_CONNECT_ATTEMPTS = 4;
/** A request read inside TLS this proxy ended, let through: nothing is marked. */
const OPEN = { kind: "open", mark: undefined } as const;
/** Past this a request that meets a closed kept connection is answered 502. */
const MAX_RESEND_BYTES = MAX_HEAD_BYTES;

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
   * carried an `egress_report` token. Called with the refusal's answer; it
   * must not throw or wait.
   */
  reportDenial?: (denial: EgressDenial) => void;
  /** Asked about such a destination first (unlisted.ts); unset, it is not. */
  forwardAllow?: ForwardAllow;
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
  /** Reported on `/healthz` and at start; see `sourceDigest`. */
  sourceDigest?: string;
  /** How long a queue may stay over `maxBufferedBytes` before the drop. */
  stallTimeoutMs?: number;
  /** How long an idle upstream connection is kept for reuse. */
  upstreamIdleMs?: number;
  /** Injected by tests; production dials with Bun. */
  connect?: UpstreamDialer;
  /** Injected by tests; production resolves through the OS. */
  resolve?: EgressResolver;
};

export async function startEgressProxy(
  options: EgressProxyOptions,
): Promise<EgressProxyServer> {
  const logger = options.logger ?? createProxyLogger();
  const resolve = options.resolve ?? systemResolver;
  const judgeUnlisted = createUnlisted({
    ...options,
    logger,
    resolve,
    inspects: options.leaves !== undefined,
  });
  const { allowedLine, bindToken } = createEgressLines(logger, options);
  const dial: UpstreamDialer = options.connect ?? Bun.connect;
  const isOwn = ownAddress(options.selfAddresses ?? interfaceAddresses);
  const maxBuffered = options.maxBufferedBytes ?? DEFAULT_MAX_BUFFERED_BYTES;
  const connectTimeoutMs =
    options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const dispatchTimeoutMs =
    options.dispatchTimeoutMs ?? DEFAULT_DISPATCH_TIMEOUT_MS;
  const headTimeoutMs = options.headTimeoutMs ?? DEFAULT_HEAD_TIMEOUT_MS;
  const health =
    options.sourceDigest === undefined
      ? "ok"
      : `ok source=${options.sourceDigest}`;
  const handshakeTimeoutMs =
    options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
  const openFiles = openFileLimitAtStart();
  const maxConnections = options.maxConnections ?? connectionsFor(openFiles);
  const queueRoom = options.queueRoomBytes ?? DEFAULT_QUEUE_ROOM_BYTES;
  /** What every connection's two queues hold, together. */
  let queued = 0;
  const maxPerClient =
    options.maxConnectionsPerClient ?? DEFAULT_MAX_CONNECTIONS_PER_CLIENT;
  const stallTimeoutMs = options.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS;
  const gateway = options.gateway && {
    host: normalizeHost(options.gateway.host),
    port: options.gateway.port,
  };
  const markListed = createListedMark({ ...options, logger, gateway });
  // The control line when the proxy would dial the gateway for the request:
  // the host and port it hands the policy and then connects to, so nothing
  // but a call to the control API can stand there.
  const laneOf = (request: ProxyRequest): Lane =>
    gateway !== undefined &&
    request.kind === "forward" &&
    request.inspected !== true &&
    request.host === gateway.host &&
    request.port === gateway.port
      ? "control"
      : "work";
  // One worker must not be able to spend the global budget on its own, and
  // no work at all may stand between a worker and the control API. Neither
  // line sets a wait: a connection stands until a slot frees or it hangs up.
  // A waiting connection holds a descriptor, so the two lines together let
  // as many wait as the work line may open.
  const waitRoom = options.waitRoom ?? createWaitRoom(maxConnections);
  const lines: Record<Lane, ReturnType<typeof createAdmission>> = {
    work: createAdmission({
      total: maxConnections,
      perClient: maxPerClient,
      waitRoom,
      bytes: { room: options.connectionRoomBytes, each: TUNNEL_BYTES },
    }),
    control: createAdmission({
      total: Number.POSITIVE_INFINITY,
      perClient: maxPerClient,
      waitRoom,
    }),
  };
  const stood: Record<Lane, { connections: number; longestMs: number }> = {
    work: { connections: 0, longestMs: 0 },
    control: { connections: 0, longestMs: 0 },
  };
  const pool = createUpstreamPool(options.upstreamIdleMs);
  const inspectTunnel = createHelloGate({ logger, drop, releaseEarly });

  /** The client is gone, whether or not a close follows an error. */
  const gone = (socket: Socket<ClientState>): void => {
    socket.data.wait?.abort();
    release(socket);
    socket.data.phase = "closed";
    forget(socket.data);
    socket.data.upstream?.end();
  };
  /**
   * How the client's socket is heard, and the socket inside the TLS this
   * proxy ended on it (intercept.ts): from the handshake on that one is the
   * client's socket.
   */
  const heard = {
    close: gone,
    data: onClientData,
    drain(socket: Socket<ClientState>): void {
      // This socket became writable, so what drains is what it is owed.
      writeQueued(socket, socket.data.toClient);
      if (socket.data.toClient.chunks.length > 0) return;
      if (socket.data.closeWhenDrained) {
        socket.data.phase = "closed";
        socket.end();
        return;
      }
      if (socket.data.reuseWhenDrained) {
        nextRequest(socket);
        return;
      }
      const upstream = socket.data.upstream;
      if (upstream !== null) startReading(upstream);
      unstall(socket);
    },
    error(socket: Socket<ClientState>, error: Error): void {
      logger.warn("Client connection failed", { error: error.message });
      gone(socket);
    },
  };
  const intercept =
    options.leaves &&
    createInterceptor({
      logger,
      leaves: options.leaves,
      handshakeTimeoutMs,
      report: options.reportDenial,
      room: (left) => lines.work.more(INSPECTED_EXTRA_BYTES, left),
      reply,
      drop,
      heard,
      ready(socket) {
        socket.data.phase = "head";
        armHeadTimer(socket);
      },
    });

  const listener: TCPSocketListener<ClientState> = Bun.listen<ClientState>({
    hostname: options.hostname ?? "0.0.0.0",
    port: options.port ?? DEFAULT_PROXY_PORT,
    socket: {
      close: heard.close,
      // Once TLS was started on it (intercept.ts) the listener's socket hears
      // the ciphertext: its ClientHello is read off it, and nothing is
      // written to it. The socket inside the TLS is heard by `heard`.
      data(socket, chunk) {
        if (socket.data.inspect === null) onClientData(socket, chunk);
        else if (socket.data.phase === "inspecting") {
          absorbHello(socket, chunk);
          inspectTunnel(socket);
        }
      },
      drain(socket) {
        if (socket.data.inspect === null) heard.drain(socket);
      },
      error: heard.error,
      open(socket) {
        const remote = socket.remoteAddress;
        socket.data = {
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
          waitingSince: performance.now(),
        };
        // With all other work, until its head says otherwise.
        stand(socket, "work");
      },
    },
  });

  /**
   * Stands the connection in `lane`'s line, out of the one it stood in. It
   * is served once a slot there is its own, and turned away only when as
   * many already wait as the line lets wait.
   *
   * A connection the work line has no place for even to wait, and whose
   * head has not been read, is not turned away yet: it may be a call to the
   * control API. It stands with its client's control calls until its head
   * says, and other work is told no then.
   */
  function stand(socket: Socket<ClientState>, lane: Lane): void {
    const state = socket.data;
    state.wait?.abort();
    const wait = new AbortController();
    const line = lines[lane];
    const mustWait = line.taken() || line.full(state.remote);
    state.wait = wait;
    state.lane = lane;
    state.phase = "waiting";
    state.waitingSince = performance.now();
    void line.admit(state.remote, wait.signal).then((slot) => {
      // It left for the other line while this one answered, or it went
      // between the answer and this turn of the loop.
      const left = state.wait !== wait;
      if (!left) state.wait = null;
      if (left || state.phase !== "waiting") {
        slot?.();
        return;
      }
      if (slot === null) {
        if (lane === "work" && gateway !== undefined && state.held === null) {
          stand(socket, "control");
        } else {
          refuse(socket);
        }
        return;
      }
      if (mustWait) {
        const ms = performance.now() - state.waitingSince;
        stood[lane].connections += 1;
        stood[lane].longestMs = Math.max(stood[lane].longestMs, ms);
      }
      admit(socket, slot);
    });
  }

  /**
   * The connection holds a slot from here: the request it sent while it
   * stood in line is served, or its head is read now.
   */
  function admit(socket: Socket<ClientState>, slot: () => void): void {
    const state = socket.data;
    state.slot = slot;
    state.phase = "head";
    startReading(socket);
    const held = state.held;
    if (held !== null) {
      state.held = null;
      void dispatch(socket, held.request, held.rest);
      return;
    }
    armHeadTimer(socket);
    // A head too large to have been read in line is answered now.
    if (state.buffer.byteLength > 0) readHead(socket);
  }

  /**
   * Answers a connection past the waiting that protects the file
   * descriptors: as many already wait in all as may be open.
   */
  function refuse(socket: Socket<ClientState>): void {
    logger.warn("Refusing connection over the concurrency cap", {
      max_connections: maxConnections,
      lane: socket.data.lane,
    });
    const again = "retry-after: 1\r\n";
    reply(socket, 503, "proxy is at its connection limit", again);
  }

  /**
   * A client that opens a socket and never speaks would otherwise hold its
   * slot forever, which is the whole of the denial of service; a kept
   * connection between requests is held to the same deadline. One that
   * sent nothing since its last answer is closed without a 408: a client
   * that pools it may have just written a request, and would take the 408
   * for that request's answer.
   */
  function armHeadTimer(socket: Socket<ClientState>): void {
    socket.data.headTimer = setTimeout(() => {
      const state = socket.data;
      if (state.phase !== "head") return;
      if (state.reused && state.buffer.byteLength === 0) {
        state.phase = "closed";
        socket.end();
        return;
      }
      logger.warn("Client never finished its request head", {
        client: state.remote,
      });
      reply(socket, 408, "request head timed out");
    }, headTimeoutMs);
  }

  /**
   * The connection may carry another request once this answer ends: the
   * client asked for it, its request body is over and has all been handed
   * to the upstream, nothing arrived past that body, and the dispatch that
   * sent it has returned. An upload the upstream answered before it was
   * over leaves bytes nobody will read as a body. A dispatch still running
   * — an answer the upstream sent before it was asked, delivered from
   * `adopt` — would go on writing the old request into the next one's
   * queue.
   */
  function reusable(socket: Socket<ClientState>): boolean {
    const state = socket.data;
    return (
      state.phase === "piping" &&
      state.keepAlive &&
      !state.discarding &&
      requestDelivered(state)
    );
  }

  /** The upstream was handed the whole request and nothing past it. */
  function requestDelivered(state: ClientState): boolean {
    return (
      !state.dispatching &&
      state.early.length === 0 &&
      state.toUpstream.chunks.length === 0 &&
      (state.body?.complete ?? false)
    );
  }

  /**
   * The exchange is over and the client asked to keep the connection: what
   * it sends from here is a new request, read and judged as if on a fresh
   * connection. Bytes the proxy saw before this reset were pipelined and
   * have been discarded, so the connection is not kept after all.
   */
  function nextRequest(socket: Socket<ClientState>): void {
    const state = socket.data;
    state.reuseWhenDrained = false;
    if (state.phase === "closed") return;
    if (state.discarding) {
      state.phase = "closed";
      socket.end();
      return;
    }
    clearStallTimer(state);
    state.body = null;
    state.buffer = new Uint8Array(0);
    state.early = [];
    state.earlyBytes = 0;
    state.keepAlive = false;
    state.phase = "head";
    state.reused = true;
    queued -= state.toUpstream.bytes;
    state.toUpstream = { bytes: 0, chunks: [] };
    state.resend = null;
    state.upstream = null;
    // Reading stopped if the old upstream fell behind on the request body.
    startReading(socket);
    armHeadTimer(socket);
  }

  /**
   * Hands the upstream bytes of a forwarded request, held as well while the
   * request may still be sent again (`resend`). `enqueue`'s answer.
   */
  function forward(
    socket: Socket<ClientState>,
    upstream: Socket<undefined>,
    bytes: Uint8Array,
  ): boolean {
    const state = socket.data;
    state.access?.sent(bytes.byteLength);
    if (state.resend !== null) {
      state.resend.bytes += bytes.byteLength;
      if (state.resend.bytes > MAX_RESEND_BYTES) state.resend = null;
      else state.resend.chunks.push(bytes);
    }
    return enqueue(upstream, state.toUpstream, bytes);
  }

  function onClientData(socket: Socket<ClientState>, chunk: Uint8Array): void {
    const state = socket.data;
    if (state.phase === "closed") return;
    if (state.phase === "connecting") {
      holdEarly(socket, chunk);
      return;
    }
    if (state.phase === "inspecting") {
      state.earlyBytes += chunk.byteLength;
      state.early.push(chunk);
      absorbHello(socket, chunk);
      inspectTunnel(socket);
      return;
    }
    if (state.phase === "piping") {
      // Counted even once the upstream went back to the pool: bytes past
      // the request are discarding whichever way the answer ended.
      const bytes = requestBytes(socket, chunk);
      const upstream = state.upstream;
      if (upstream === null || bytes === null || bytes.byteLength === 0) {
        return;
      }
      if (!forward(socket, upstream, bytes)) {
        stall(
          socket,
          socket,
          "Dropping a connection whose upstream fell behind",
        );
      }
      return;
    }
    if (state.phase === "waiting") {
      holdInLine(socket, chunk);
      return;
    }
    state.buffer = concat(state.buffer, chunk);
    readHead(socket);
  }

  /**
   * What a connection sends while it stands in line: held, not judged. Read
   * up to a head's worth so a client that hangs up is seen to and gives its
   * place back; a paused socket hears no close. Past that, reading stops
   * until a slot comes. The head is read for one thing, the line it belongs
   * in: a call to the control API leaves the work line for its own.
   */
  function holdInLine(socket: Socket<ClientState>, chunk: Uint8Array): void {
    const state = socket.data;
    if (state.held !== null) {
      state.held.rest = concat(state.held.rest, chunk);
      if (state.held.rest.byteLength > MAX_HEAD_BYTES) stopReading(socket);
      return;
    }
    state.buffer = concat(state.buffer, chunk);
    const taken = takeHead(state);
    if (taken === "large") {
      stopReading(socket);
      return;
    }
    if (taken === null) return;
    state.held = taken;
    if (taken.rest.byteLength > MAX_HEAD_BYTES) stopReading(socket);
    if (laneOf(taken.request) !== state.lane) {
      stand(socket, laneOf(taken.request));
    }
  }

  /** `takeRequest` off the connection's buffer, which a request empties. */
  function takeHead(state: ClientState): ReturnType<typeof takeRequest> {
    const taken = takeRequest(
      state.buffer,
      MAX_HEAD_BYTES,
      state.inspect ?? undefined,
    );
    if (taken !== null && taken !== "large") state.buffer = new Uint8Array(0);
    return taken;
  }

  function readHead(socket: Socket<ClientState>): void {
    const state = socket.data;
    const taken = takeHead(state);
    if (taken === "large") {
      reply(socket, 431, "request head is too large");
      return;
    }
    if (taken === null) return;
    clearHeadTimer(state);
    if (laneOf(taken.request) === state.lane) {
      void dispatch(socket, taken.request, taken.rest);
      return;
    }
    // The slot it holds is the other line's: a connection that came in for
    // the control API and now asks for something else, or one kept from
    // other work that now calls the control API. It gives that slot back
    // and stands in the line its request belongs in, like one just opened.
    state.held = taken;
    const slot = state.slot;
    state.slot = null;
    slot?.();
    stand(socket, laneOf(taken.request));
  }

  async function dispatch(
    socket: Socket<ClientState>,
    request: ProxyRequest,
    rest: Uint8Array,
  ): Promise<void> {
    socket.data.dispatching = true;
    try {
      await runDispatch(socket, request, rest);
    } finally {
      socket.data.dispatching = false;
      if (socket.data.releaseDeferred) release(socket);
    }
  }

  async function runDispatch(
    socket: Socket<ClientState>,
    request: ProxyRequest,
    rest: Uint8Array,
  ): Promise<void> {
    const state = socket.data;
    // Read through a call so the type checker does not narrow `phase` across
    // the awaits below: the client can close while we resolve or connect.
    const closed = (): boolean => socket.data.phase === "closed";
    if (request.kind === "health") {
      reply(socket, 200, health);
      return;
    }
    if (request.kind === "bind") {
      const answer = await bindToken(request.proxyAuthorization, state.remote);
      if (!closed()) reply(socket, answer.status, answer.message, answer.head);
      return;
    }
    if (request.kind === "invalid") {
      logger.warn("Rejecting a malformed proxy request", {
        reason: request.reason,
      });
      reply(socket, request.status, request.reason);
      return;
    }
    state.phase = "connecting";
    state.access = null;
    if (request.kind === "forward") {
      state.body = createBodyFramer(request.body);
      state.keepAlive = request.keepAlive;
    }
    // Bytes pipelined in the same segment as the head are early bytes too.
    if (!holdEarly(socket, rest)) return;
    let expiry = Date.now() + dispatchTimeoutMs;
    const left = (): number => expiry - Date.now();
    // A request read inside TLS this proxy ended goes where its CONNECT was
    // judged to go: no name is looked up and no list asked again.
    const inspect =
      request.kind === "forward" && request.inspected ? state.inspect : null;
    let decision: Awaited<ReturnType<typeof decideEgress>>;
    try {
      // `decideEgress` resolves the name, and a resolver has no deadline of
      // its own. Without this race a hung lookup holds the slot for ever.
      decision =
        inspect?.decision ??
        (await withDeadline(
          decideEgress(
            options.policy,
            { host: request.host, port: request.port },
            resolve,
          ),
          left(),
          `looking up ${request.host} timed out`,
        ));
    } catch (error) {
      if (closed()) return;
      const reason = messageOf(error);
      logger.warn("Egress lookup timed out", {
        ...loggedHost(request.host),
        port: request.port,
      });
      reply(socket, 504, reason);
      return;
    }
    if (closed()) return;
    const listed =
      inspect === null
        ? await markListed(request, decision, state.remote, left)
        : (intercept?.refuse(inspect, request) ?? OPEN);
    if (closed()) return;
    if (listed.kind === "reply") {
      reply(socket, listed.status, listed.message, listed.head);
      return;
    }
    const { mark } = listed;
    let opened: UnlistedOpen | null = null;
    if (!decision.allowed) {
      // A CONNECT authority is only split at its last colon, so a malformed
      // one can carry a path or userinfo, and an absolute-form URL can name
      // port 0; neither is echoed, reported or asked about.
      const unlisted =
        decision.reason === NOT_ALLOWLISTED &&
        reportable(request.host) &&
        request.port >= 1 &&
        request.port <= 65_535;
      const token = unlisted
        ? reportTokenOf(request.proxyAuthorization())
        : undefined;
      const verdict = await judgeUnlisted(
        request,
        decision,
        token,
        refusalWords(request, decision.reason, unlisted),
        state.remote,
        left,
      );
      if (closed()) return;
      if (verdict.kind === "reply") {
        reply(socket, verdict.status, verdict.message, verdict.head);
        return;
      }
      opened = verdict;
      decision = verdict.decision;
    }
    // Not a destination: a request sent through this proxy to one of its
    // own listeners would arrive there as the proxy's, not as the client's.
    const refuseOwn = (address: string | null): void => {
      logger.warn("Egress denied", {
        host: request.host,
        method: request.kind,
        port: request.port,
        reason:
          address === null
            ? "this proxy's own addresses could not be read"
            : `${address} is this proxy's own`,
      });
      if (address === null) {
        reply(socket, 503, "this proxy's own addresses could not be read");
      } else {
        reply(socket, 403, "egress denied: the destination is this proxy");
      }
    };
    /**
     * The first of `addresses` that is this proxy's own, undefined when
     * none is, null when its interfaces cannot be read: nothing is dialled
     * then.
     */
    const ownAmong = (
      addresses: readonly string[],
    ): string | null | undefined => {
      try {
        return addresses.find(isOwn);
      } catch {
        return null;
      }
    };
    const self = ownAmong(decision.addresses);
    if (self !== undefined) {
      refuseOwn(self);
      return;
    }
    // Rules on a tunnel's answer: its TLS is ended here, and nothing dialled.
    if (request.kind === "connect" && opened?.rules !== undefined) {
      await intercept?.begin(socket, request, opened, opened.rules, left);
      return;
    }
    // What goes upstream. An API connection's request is asked about on its
    // own, before anything is dialled: the head then carries the keys the
    // answer names, and no credential the client sent.
    let head = request.kind === "forward" ? request.head : "";
    let secrets: readonly string[] = [];
    const slots = inspect?.opened.connection?.headers;
    if (slots !== undefined && request.kind === "forward") {
      const answer = await options.connectionRequests?.(
        {
          token: inspect?.token ?? "",
          client: state.remote,
          host: request.host,
          port: request.port,
          methods: request.methods,
          path: request.path,
          rawPath: request.rawPath,
          head,
        },
        slots,
      );
      if (closed()) return;
      if (answer?.kind !== "send") {
        reply(
          socket,
          answer?.status ?? 503,
          answer?.message ??
            "egress denied: the connection is not checked here",
          answer?.head,
        );
        return;
      }
      ({ head, secrets } = answer);
      expiry = Date.now() + dispatchTimeoutMs;
    }
    // Every address in the decision passed the same policy, so a dead first
    // answer (dual stack, round robin) is a reason to try the next one, not
    // to fail the request.
    const candidates = decision.addresses.slice(0, MAX_CONNECT_ATTEMPTS);
    let dialled = "";
    /**
     * The first candidate that connects, its address `dialled`; null once the
     * client is gone or has been answered a refusal. `resend` is what a
     * forwarded request that goes down a kept connection does when that
     * connection turns out closed; without it every candidate is dialled.
     */
    const connect = async (
      resend: (() => boolean) | null,
    ): Promise<UpstreamAttempt | null> => {
      let lastError = "no address to connect to";
      for (const address of candidates) {
        const budget = Math.min(connectTimeoutMs, left());
        if (budget <= 0) {
          lastError = `dispatch deadline of ${dispatchTimeoutMs}ms exceeded`;
          break;
        }
        // Asked again: an earlier candidate may have taken long enough for
        // this one to have become an address of this proxy.
        const taken = ownAmong([address]);
        if (taken !== undefined) {
          refuseOwn(taken);
          return null;
        }
        let attempt: UpstreamAttempt;
        try {
          attempt = await connectUpstream(
            socket,
            address,
            request.port,
            budget,
            request.kind === "forward"
              ? createResponseRewriter(MAX_HEAD_BYTES, {
                  headOnly: head.startsWith("HEAD "),
                  keepOpen: () => reusable(socket),
                  secrets,
                })
              : null,
            resend,
            inspect,
          );
        } catch (error) {
          lastError = messageOf(error);
          if (closed()) return null;
          logger.warn("Upstream connection failed", {
            address,
            error: lastError,
            host: request.host,
            port: request.port,
          });
          continue;
        }
        if (closed()) {
          attempt.abandon();
          return null;
        }
        allowedLine(request, state.remote, address, decision.scope, mark);
        dialled = address;
        return attempt;
      }
      reply(socket, 502, `upstream connection failed: ${lastError}`);
      return null;
    };
    /**
     * A kept upstream connection may already be closed by its upstream,
     * which shows only once a request is written to it: a Bun server that
     * stopped listening ends a kept connection at its next request, unread.
     * So one `resendable` allows is sent again, once, down a new connection.
     */
    const sendAgain = (): boolean => {
      const sent = state.resend;
      if (sent === null || state.phase !== "piping" || state.dispatching) {
        return false;
      }
      logger.info("Sending a request again: its kept connection had closed", {
        host: request.host,
        port: request.port,
      });
      // What the client sends meanwhile is held, as while first connecting.
      state.phase = "connecting";
      state.resend = null;
      queued -= state.toUpstream.bytes;
      state.toUpstream = { bytes: 0, chunks: [] };
      state.upstream = null;
      clearStallTimer(state);
      startReading(socket);
      expiry = Date.now() + dispatchTimeoutMs;
      state.dispatching = true;
      void connect(null)
        .then((fresh) => {
          if (fresh === null) return;
          state.upstream = fresh.socket;
          state.phase = "piping";
          fresh.adopt();
          for (const chunk of sent.chunks) {
            enqueue(fresh.socket, state.toUpstream, chunk);
          }
          releaseEarly(socket, fresh.socket);
        })
        .finally(() => {
          state.dispatching = false;
          if (state.releaseDeferred) release(socket);
        });
      return true;
    };
    const upstream = await connect(
      request.kind === "forward" ? sendAgain : null,
    );
    if (upstream === null) return;
    // An inspected connection is watched once for each address it reaches.
    const settling =
      inspect === null
        ? opened
        : upstream.kept || inspect.settled.has(dialled)
          ? null
          : inspect.opened;
    if (settling !== null) {
      const piped = upstream.socket;
      const refusal = await settling.settle(
        dialled,
        () => drop(socket),
        () => !closed() && (inspect !== null || socket.data.upstream === piped),
      );
      if (refusal === null) inspect?.settled.add(dialled);
      if (closed() || refusal !== null) upstream.abandon();
      if (closed()) return;
      if (refusal !== null) {
        reply(socket, refusal.status, refusal.message, refusal.head);
        return;
      }
    }
    // Only what the workspace's own addresses open, past their last check,
    // and only for a request that says whose it is.
    const whose = reportTokenOf(request.proxyAuthorization());
    if (whose !== undefined && (inspect ?? opened) !== null) {
      state.access =
        options.access?.open({
          token: whose,
          host: request.host,
          port: request.port,
          network: decision.scope,
        }) ?? null;
    }
    state.upstream = upstream.socket;
    if (request.kind === "connect") {
      // The client only starts its handshake once it has the 200, and the
      // tunnel only starts carrying bytes once that handshake names the
      // authority we judged. Bytes pipelined behind the CONNECT are already
      // in `early` and go through the same gate.
      state.phase = "inspecting";
      state.tunnelHost = request.host;
      state.hello = new Uint8Array(MAX_CLIENT_HELLO_BYTES);
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      // Adopted after the 200: an upstream that spoke first is delivered
      // behind the status line, never in front of it.
      upstream.adopt();
      state.helloTimer = setTimeout(() => {
        if (socket.data.phase !== "inspecting") return;
        logger.warn(
          "Dropping a tunnel whose client never finished its ClientHello",
          {
            host: request.host,
            port: request.port,
          },
        );
        drop(socket);
      }, handshakeTimeoutMs);
      // Bytes pipelined behind the CONNECT are already in `early`.
      for (const pending of state.early) absorbHello(socket, pending);
      inspectTunnel(socket);
      return;
    }
    state.phase = "piping";
    state.resend =
      upstream.kept && resendable(head, laneOf(request))
        ? { bytes: 0, chunks: [] }
        : null;
    upstream.adopt();
    forward(socket, upstream.socket, new TextEncoder().encode(head));
    releaseEarly(socket, upstream.socket);
  }

  /** Hands the client's early bytes to the upstream once it may have them. */
  function releaseEarly(
    socket: Socket<ClientState>,
    upstream: Socket<undefined>,
  ): void {
    const state = socket.data;
    state.earlyBytes = 0;
    // Every early chunk was already accepted from the client, so all of them
    // are queued whatever the cap says; only the reading stops.
    let keepingUp = true;
    for (const pending of state.early.splice(0)) {
      keepingUp = forward(socket, upstream, pending);
    }
    if (!keepingUp) {
      stall(socket, socket, "Dropping a connection whose upstream fell behind");
    }
  }

  /**
   * Keeps what the client sends while the upstream is still being dialled.
   * That window is bounded in time but not in bytes unless we bound it, and
   * the bound counts only what will be delivered: bytes past a request are
   * discarded here, not held. False once the connection has been dropped.
   */
  function holdEarly(socket: Socket<ClientState>, chunk: Uint8Array): boolean {
    const state = socket.data;
    const bytes = requestBytes(socket, chunk);
    if (bytes === null) return false;
    if (bytes.byteLength === 0) return true;
    state.earlyBytes += bytes.byteLength;
    if (state.earlyBytes > maxBuffered) {
      logger.warn("Dropping a connection that outran the upstream handshake");
      drop(socket);
      return false;
    }
    state.early.push(bytes);
    return true;
  }

  /**
   * What of a client chunk goes to the upstream: all of it on a tunnel, and
   * on a forwarded request only what is still its body. Null once a
   * malformed body has dropped the connection.
   */
  function requestBytes(
    socket: Socket<ClientState>,
    chunk: Uint8Array,
  ): Uint8Array | null {
    const body = socket.data.body;
    if (body === null) return chunk;
    const taken = body.take(chunk);
    if ("error" in taken) {
      logger.warn("Dropping a request whose body is malformed", {
        reason: taken.error,
      });
      drop(socket);
      return null;
    }
    if (taken.dropped > 0 && !socket.data.discarding) {
      // Once per connection: a client can keep sending for as long as the
      // answer takes.
      socket.data.discarding = true;
      logger.warn("Discarding bytes sent past the request", {
        bytes: taken.dropped,
      });
    }
    return taken.forward;
  }

  /**
   * `answer` reads a forwarded exchange's answer on its way to the client
   * (response.ts); a tunnel's bytes are TLS and pass untouched. Given
   * `resend`, a forwarded exchange takes a kept connection when there is
   * one, and `resend` is asked to send the request again if that connection
   * closes before a byte of an answer: true when it does.
   */
  function connectUpstream(
    client: Socket<ClientState>,
    address: string,
    port: number,
    timeoutMs: number,
    answer: ResponseRewriter | null,
    resend: (() => boolean) | null,
    secure: { host: string; id: number } | null = null,
  ): Promise<UpstreamAttempt> {
    // The client socket lives in this closure rather than in `socket.data`:
    // a connection that fails before `open` never gets its data assigned,
    // and the handlers still have to be able to clean up.
    //
    // An attempt we gave up on can still open afterwards, and one that
    // opened can speak before the dial reports back. By then another address
    // may be carrying the tunnel, so nothing here reaches the client until
    // `adopt`: bytes are held, a close or error is remembered, and a hold
    // past the cap pauses this socket alone. The connect deadline bounds how
    // long any of it can sit.
    let phase: "pending" | "adopted" | "abandoned" | "finished" = "pending";
    const held: Queue = { bytes: 0, chunks: [] };
    let closedEarly = false;
    let failedEarly: Error | null = null;
    let upstream: Socket<undefined> | null = null;
    // A TLS upstream is kept for the client connection it was dialled for.
    const key =
      secure === null
        ? `${address} ${port}`
        : `tls ${secure.id} ${secure.host} ${address} ${port}`;
    /** The upstream has sent something since this exchange took it. */
    let heard = false;
    let kept = false;
    /** A kept connection that closed unanswered, its request sent again. */
    const sentAgain = (): boolean => {
      if (!kept || heard || phase !== "adopted" || resend?.() !== true) {
        return false;
      }
      phase = "finished";
      upstream?.end();
      return true;
    };
    /** A forwarded answer the client must not see a torn piece of. */
    const refuseAnswer = (reason: string): void => {
      // The upstream's close after our own 502 comes back through here.
      if (client.data.phase === "closed") return;
      logger.warn("Dropping a forwarded response that failed its framing", {
        reason,
      });
      upstream?.end();
      if (answer?.started) drop(client);
      else reply(client, 502, `upstream ${reason}`);
    };
    /** false once the client's queue is past its cap. */
    const deliver = (chunk: Uint8Array): boolean => {
      if (phase === "finished" || client.data.phase === "closed") return true;
      client.data.access?.received(chunk.byteLength);
      if (answer === null) {
        return enqueue(client, client.data.toClient, chunk);
      }
      const result = answer.push(chunk);
      if ("error" in result) {
        refuseAnswer(result.error);
        return true;
      }
      const keepingUp =
        result.bytes.byteLength === 0 ||
        enqueue(client, client.data.toClient, result.bytes);
      if (!answer.complete) return keepingUp;
      // The exchange is over whether or not the upstream agrees. From here
      // nothing this upstream does reaches the client, which may already be
      // on its next request.
      phase = "finished";
      if (
        upstream !== null &&
        answer.upstreamReusable &&
        requestDelivered(client.data)
      ) {
        if (client.data.upstream === upstream) client.data.upstream = null;
        startReading(upstream);
        pool.park(key, upstream);
      } else {
        upstream?.end();
      }
      if (answer.closes || !reusable(client)) {
        // Ending it here is what stops a client that ignores
        // `connection: close` from waiting on this socket for an answer to
        // its next request.
        endClient();
      } else if (client.data.toClient.chunks.length > 0) {
        client.data.reuseWhenDrained = true;
      } else {
        nextRequest(client);
      }
      return true;
    };
    /** Ends the client once whatever it is still owed has been written. */
    const endClient = (): void => {
      if (client.data.toClient.chunks.length > 0) {
        client.data.closeWhenDrained = true;
        return;
      }
      client.end();
    };
    const onClose = (): void => {
      if (phase === "finished") return;
      if (answer !== null && !answer.done) {
        if (sentAgain()) return;
        refuseAnswer("closed before its response head was complete");
        return;
      }
      // The upstream closing is how a close-delimited response ends — but
      // the tail of that response may still be queued for a slow client.
      endClient();
    };
    const onError = (error: Error): void => {
      if (phase === "finished") return;
      if (sentAgain()) return;
      logger.warn("Upstream connection failed", { error: error.message });
      client.end();
    };
    const handlers: UpstreamHandlers = {
      close() {
        if (phase === "abandoned") return;
        if (phase === "pending") {
          closedEarly = true;
          return;
        }
        onClose();
      },
      data(socket, chunk) {
        // Finished: the client may be on its next request, which this
        // upstream has no part in.
        if (phase === "abandoned" || phase === "finished") return;
        heard = true;
        client.data.resend = null;
        if (phase === "pending") {
          held.chunks.push(chunk);
          held.bytes += chunk.byteLength;
          if (held.bytes > maxBuffered) stopReading(socket);
          return;
        }
        if (!deliver(chunk)) {
          stall(
            client,
            socket,
            "Dropping a connection whose client fell behind",
          );
        }
      },
      drain(socket) {
        if (phase !== "adopted") return;
        // The upstream became writable, so what drains is what it is owed.
        writeQueued(socket, client.data.toUpstream);
        if (client.data.toUpstream.chunks.length > 0) return;
        startReading(client);
        unstall(client);
      },
      error(_socket, error) {
        if (phase === "abandoned") return;
        if (phase === "pending") {
          failedEarly = error;
          return;
        }
        onError(error);
      },
    };
    const attempt = (socket: Socket<undefined>): UpstreamAttempt => {
      upstream = socket;
      return {
        socket,
        kept,
        adopt() {
          if (phase !== "pending") return;
          phase = "adopted";
          let keepingUp = true;
          for (const chunk of held.chunks.splice(0)) {
            keepingUp = deliver(chunk);
          }
          held.bytes = 0;
          if (keepingUp) startReading(socket);
          else
            stall(
              client,
              socket,
              "Dropping a connection whose client fell behind",
            );
          if (failedEarly !== null) onError(failedEarly);
          else if (closedEarly) onClose();
        },
        abandon() {
          if (phase !== "pending") return;
          phase = "abandoned";
          held.chunks.length = 0;
          held.bytes = 0;
          socket.end();
        },
      };
    };
    const idle =
      answer === null || resend === null ? null : pool.take(key, handlers);
    if (idle !== null) {
      kept = true;
      return Promise.resolve(attempt(idle));
    }
    const routed = pool.routed(handlers);
    const to = { hostname: address, port, socket: routed.handlers };
    const pending =
      secure === null ? dial(to) : dialVerified(dial, to, secure.host);
    // Bun.connect has no deadline of its own; a black-holed address would
    // otherwise hold the client socket open forever.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        // The connect may still succeed after we gave up on it; close it
        // rather than leak a socket nobody is reading.
        phase = "abandoned";
        held.chunks.length = 0;
        held.bytes = 0;
        pending.then((late) => late.end()).catch(() => undefined);
        reject(
          new Error(
            `connect to ${address}:${port} timed out after ${timeoutMs}ms`,
          ),
        );
      }, timeoutMs);
      timer.unref();
    });
    // Without the clear, every short-lived request leaves a live timer and
    // its closure registered for the full deadline.
    const opened = (socket: Socket<undefined>): UpstreamAttempt => {
      routed.opened(socket);
      return attempt(socket);
    };
    return Promise.race([pending.then(opened), deadline]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
  }

  /**
   * A queue past its cap means one side is slower than the other. Stop
   * reading from the fast side rather than dropping the pair: the bytes
   * already accepted still have to arrive in order, and a transfer cut at
   * the cap reaches the worker as a truncated download, not as an error it
   * can act on. The deadline is what still separates a slow peer from one
   * that has stopped reading — past the request head nothing else reaps it.
   */
  function stall(
    socket: Socket<ClientState>,
    source: Socket<unknown>,
    reason: string,
  ): void {
    stopReading(source);
    if (socket.data.stallTimer !== undefined) return;
    // "room": all queues together are past their room; "stall": this
    // connection's own queue is past its floor.
    arm(socket, reason, queued > queueRoom ? "room" : "stall");
  }

  /**
   * The deadline measures a window with no progress, not the age of the
   * stall. A peer reading at a steady trickle can take longer than the
   * timeout to clear a full queue, and cutting it there would be the
   * truncation this exists to remove.
   */
  function arm(
    socket: Socket<ClientState>,
    reason: string,
    cause: "room" | "stall",
  ): void {
    socket.data.stallBytes = owed(socket.data);
    socket.data.stallTimer = setTimeout(() => {
      if (owed(socket.data) < socket.data.stallBytes) {
        arm(socket, reason, cause);
        return;
      }
      socket.data.stallTimer = undefined;
      logger.warn(reason, { cause, queuedBytes: queued });
      drop(socket);
    }, stallTimeoutMs);
  }

  /**
   * Writes `chunk`, queueing what the target does not take. False once the
   * sender is to stop being read: its own queue is past its floor, or it
   * left bytes queued while all the queues together are past their room. A
   * target that takes everything at once is never held back by the others.
   */
  function enqueue(
    target: Socket<unknown>,
    queue: Queue,
    chunk: Uint8Array,
  ): boolean {
    const before = queue.bytes;
    const keepingUp = push(target, queue, chunk, maxBuffered);
    queued += queue.bytes - before;
    return keepingUp && (queue.bytes === 0 || queued <= queueRoom);
  }

  /** Hands the target what it now takes of its queue. */
  function writeQueued(target: Socket<unknown>, queue: Queue): void {
    const before = queue.bytes;
    flush(target, queue);
    queued += queue.bytes - before;
  }

  /** The connection is gone, and what was queued on it goes with it. */
  function forget(state: ClientState): void {
    queued -= owed(state);
    state.toClient = { bytes: 0, chunks: [] };
    state.toUpstream = { bytes: 0, chunks: [] };
  }

  /** Both queues drained, so neither side is owed anything: disarm. */
  function unstall(socket: Socket<ClientState>): void {
    if (socket.data.stallTimer === undefined) return;
    if (socket.data.toClient.chunks.length > 0) return;
    if (socket.data.toUpstream.chunks.length > 0) return;
    clearTimeout(socket.data.stallTimer);
    socket.data.stallTimer = undefined;
  }

  function release(socket: Socket<ClientState>): void {
    clearHeadTimer(socket.data);
    clearHelloTimer(socket.data);
    clearStallTimer(socket.data);
    const slot = socket.data.slot;
    if (slot === null) return;
    if (socket.data.dispatching) {
      // The outbound attempt outlives the client socket by up to the connect
      // deadline. Freeing the slot now would let a client that disconnects
      // immediately open another one per in-flight connect and walk past
      // both caps while the dead sockets pile up.
      socket.data.releaseDeferred = true;
      return;
    }
    socket.data.slot = null;
    slot();
  }

  function drop(socket: Socket<ClientState>): void {
    socket.data.upstream?.end();
    socket.data.phase = "closed";
    socket.end();
  }

  function reply(
    socket: Socket<ClientState>,
    status: number,
    message: string,
    head = "",
  ): void {
    socket.data.phase = "closed";
    clearHeadTimer(socket.data);
    socket.end(plainReply(status, message, head));
  }

  logger.info("Egress proxy listening", {
    allow: options.policy.allow.map(describe),
    allow_private: options.policy.allowPrivate.map(describe),
    gateway: gateway === undefined ? null : describe(gateway),
    // What bounds the forward proxy: descriptors or memory for how many
    // connections, memory for what they hold.
    max_connections: maxConnections,
    connections_from: options.connectionsFrom ?? "open_files",
    connection_room_bytes: options.connectionRoomBytes ?? null,
    open_files: openFiles,
    queue_room_bytes: queueRoom,
    port: listener.port,
    source: options.sourceDigest,
  });
  return {
    port: listener.port,
    queuedBytes: () => queued,
    stood: () => ({ work: { ...stood.work }, control: { ...stood.control } }),
    stop(): void {
      listener.stop(true);
      pool.closeAll();
    },
  };
}
