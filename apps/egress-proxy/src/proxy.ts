import { isIP } from "node:net";
import type { Socket, TCPSocketListener } from "bun";
import { interfaceAddresses } from "./address-report.ts";
import { createAdmission } from "./admission.ts";
import { type EgressDenial, reportTokenOf } from "./denial-report.ts";
import type {
  ForwardAllow,
  ForwardGrant,
  ForwardQuestion,
} from "./forward-allow.ts";
import { addressKey } from "./host-key.ts";
import { classifyAddress } from "./ip-address.ts";
import type { ProxyLogger } from "./logger.ts";
import { createProxyLogger } from "./logger.ts";
import { messageOf } from "./message-of.ts";
import { connectionsFor, openFileLimitAtStart } from "./open-files.ts";
import {
  decideEgress,
  type EgressDestination,
  type EgressPolicy,
  type EgressResolver,
  NOT_ALLOWLISTED,
  normalizeHost,
} from "./policy.ts";
import {
  concat,
  flush,
  push,
  type Queue,
  startReading,
  stopReading,
} from "./proxy-sockets.ts";
import { describe, loggedHost, nameable, reasonPhrase } from "./proxy-words.ts";
import {
  type BodyFramer,
  createBodyFramer,
  type ProxyRequest,
  takeRequest,
} from "./request.ts";
import { createResponseRewriter, type ResponseRewriter } from "./response.ts";
import {
  type ClientHelloCursor,
  MAX_CLIENT_HELLO_BYTES,
  parseClientHelloSni,
} from "./tls.ts";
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

/** The line a request stands in: the control API's, or all other work's. */
export type Lane = "work" | "control";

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
   * the file descriptors this process may open when unset: a connection at
   * rest holds a descriptor and next to no memory, so the descriptors are
   * what bounds how many there are (open-files.ts).
   */
  maxConnections?: number;
  /**
   * From one client, in each line. With as many again waiting, this is
   * what keeps one worker from holding the proxy's file descriptors.
   */
  maxConnectionsPerClient?: number;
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
   * carried an `egress_report` token. Called after the refusal is answered;
   * it must not throw or wait.
   */
  reportDenial?: (denial: EgressDenial) => void;
  /**
   * Asked about a destination off the lists when the request carried an
   * `egress_report` token: the workspace's allowed addresses, through the
   * authorizer. Unset, the lists alone decide.
   */
  forwardAllow?: ForwardAllow;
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

export type EgressProxyServer = {
  readonly port: number;
  /** Bytes queued for slow peers on open connections; high when waits grow. */
  queuedBytes(): number;
  /**
   * Connections that found their line full, stood in it and were served,
   * by line, and the longest any of them stood.
   */
  stood(): Record<Lane, { connections: number; longestMs: number }>;
  stop(): void;
};

/** The one thing a test needs to hold open: how an upstream is dialled. */
type UpstreamDialer = (options: {
  hostname: string;
  port: number;
  socket: NonNullable<Parameters<typeof Bun.connect<undefined>>[0]>["socket"];
}) => Promise<Socket<undefined>>;

/**
 * One dialled address. Until `adopt` names it the tunnel's upstream, its
 * handlers touch nothing on the client: what the upstream sends first is
 * held here, and a hold past the cap only pauses this socket. The client's
 * queues and stall timer belong to the attempt that won, and to it alone.
 */
type UpstreamAttempt = {
  socket: Socket<undefined>;
  /** Wires the attempt into the client and delivers what it held. */
  adopt(): void;
  /** Discards what it held and closes it; the client never hears of it. */
  abandon(): void;
};

type ClientState = {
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
  remote: string;
  /** Armed while a queue sits over its cap; a peer that never drains dies. */
  stallTimer: ReturnType<typeof setTimeout> | undefined;
  /** Queue depth when the current deadline was armed, to measure progress. */
  stallBytes: number;
  /** Bytes owed to the client; flushed from the client's own drain. */
  toClient: Queue;
  /** Bytes owed to the upstream; flushed from the upstream's drain. */
  toUpstream: Queue;
  upstream: Socket<undefined> | null;
  /** Stops asking about an exchange opened on a workspace's allowed address. */
  unwatch: (() => void) | null;
};

/** A destination off the lists that the workspace's allowed addresses open. */
type Forwarded = {
  question: ForwardQuestion;
  grant: ForwardGrant;
  addresses: string[];
};

const UNREAD = "allow list could not be read";

export async function startEgressProxy(
  options: EgressProxyOptions,
): Promise<EgressProxyServer> {
  const logger = options.logger ?? createProxyLogger();
  const resolve = options.resolve ?? systemResolver;
  const dial: UpstreamDialer = options.connect ?? Bun.connect;
  const selfAddresses = options.selfAddresses ?? interfaceAddresses;
  /**
   * Whether `address` is this proxy's own right now. With a loopback
   * interface every loopback address is: all of 127.0.0.0/8 arrives at the
   * listeners, whichever of them the interface is given as.
   */
  const isOwn = (address: string): boolean => {
    const own = selfAddresses();
    const key = addressKey(address);
    if (own.some((mine) => addressKey(mine) === key)) return true;
    const loopback = (one: string) => classifyAddress(one) === "loopback";
    return (
      (loopback(address) || loopback(key ?? address)) && own.some(loopback)
    );
  };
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
  const openFiles =
    options.maxConnections === undefined ? openFileLimitAtStart() : null;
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
  // The control line when the proxy would dial the gateway for the request:
  // the host and port it hands the policy and then connects to, so nothing
  // but a call to the control API can stand there.
  const laneOf = (request: ProxyRequest): Lane =>
    gateway !== undefined &&
    request.kind === "forward" &&
    request.host === gateway.host &&
    request.port === gateway.port
      ? "control"
      : "work";
  // One worker must not be able to spend the global budget on its own, and
  // no work at all may stand between a worker and the control API. Neither
  // line sets a wait: a connection stands until a slot frees or it hangs up.
  const lines: Record<Lane, ReturnType<typeof createAdmission>> = {
    work: createAdmission({ total: maxConnections, perClient: maxPerClient }),
    control: createAdmission({
      total: Number.POSITIVE_INFINITY,
      perClient: maxPerClient,
    }),
  };
  const stood: Record<Lane, { connections: number; longestMs: number }> = {
    work: { connections: 0, longestMs: 0 },
    control: { connections: 0, longestMs: 0 },
  };
  const pool = createUpstreamPool(options.upstreamIdleMs);

  const listener: TCPSocketListener<ClientState> = Bun.listen<ClientState>({
    hostname: options.hostname ?? "0.0.0.0",
    port: options.port ?? DEFAULT_PROXY_PORT,
    socket: {
      close(socket) {
        socket.data.wait?.abort();
        unwatch(socket.data);
        release(socket);
        socket.data.phase = "closed";
        forget(socket.data);
        socket.data.upstream?.end();
      },
      data(socket, chunk) {
        onClientData(socket, chunk);
      },
      drain(socket) {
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
      error(socket, error) {
        logger.warn("Client connection failed", { error: error.message });
        socket.data.wait?.abort();
        unwatch(socket.data);
        release(socket);
        // Nothing more is queued for it, whether or not a close follows.
        socket.data.phase = "closed";
        forget(socket.data);
        socket.data.upstream?.end();
      },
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
          tunnelHost: null,
          upstream: null,
          unwatch: null,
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
   * Answers a connection past the counts that protect the file descriptors,
   * in the words it always had: as many of its client's already wait as may
   * be open, or as many in all.
   */
  function refuse(socket: Socket<ClientState>): void {
    const state = socket.data;
    const line = lines[state.lane];
    // Every slot taken is the proxy's own limit, said first as it always was.
    if (!line.taken() && line.full(state.remote)) {
      logger.warn("Refusing connection over this client's cap", {
        client: state.remote,
        lane: state.lane,
        max_per_client: maxPerClient,
      });
      reply(socket, 503, "too many connections from this client");
      return;
    }
    logger.warn("Refusing connection over the concurrency cap", {
      max_connections: maxConnections,
    });
    reply(socket, 503, "proxy is at its connection limit");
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
    // The next request on it is judged afresh, and asked about if need be.
    unwatch(state);
    state.body = null;
    state.buffer = new Uint8Array(0);
    state.early = [];
    state.earlyBytes = 0;
    state.keepAlive = false;
    state.phase = "head";
    state.reused = true;
    queued -= state.toUpstream.bytes;
    state.toUpstream = { bytes: 0, chunks: [] };
    state.upstream = null;
    // Reading stopped if the old upstream fell behind on the request body.
    startReading(socket);
    armHeadTimer(socket);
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
      if (!enqueue(upstream, state.toUpstream, bytes)) {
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
    const taken = takeRequest(state.buffer, MAX_HEAD_BYTES);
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
    if (request.kind === "invalid") {
      logger.warn("Rejecting a malformed proxy request", {
        reason: request.reason,
      });
      reply(socket, request.status, request.reason);
      return;
    }
    state.phase = "connecting";
    if (request.kind === "forward") {
      state.body = createBodyFramer(request.body);
      state.keepAlive = request.keepAlive;
    }
    // Bytes pipelined in the same segment as the head are early bytes too.
    if (!holdEarly(socket, rest)) return;
    const expiry = Date.now() + dispatchTimeoutMs;
    const left = (): number => expiry - Date.now();
    let decision: Awaited<ReturnType<typeof decideEgress>>;
    try {
      // `decideEgress` resolves the name, and a resolver has no deadline of
      // its own. Without this race a hung lookup holds the slot for ever.
      decision = await withDeadline(
        decideEgress(
          options.policy,
          { host: request.host, port: request.port },
          resolve,
        ),
        left(),
        `looking up ${request.host} timed out`,
      );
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
    let forwarded: Forwarded | null = null;
    if (!decision.allowed) {
      const unresolved = decision.failure === "unresolved";
      const destination = { host: request.host, port: request.port };
      // A CONNECT authority is only split at its last colon, so a malformed
      // one can carry a path or userinfo, and an absolute-form URL can name
      // port 0; neither is echoed, reported or asked about.
      const unlisted =
        !unresolved &&
        decision.reason === NOT_ALLOWLISTED &&
        nameable(request.host) &&
        request.port >= 1 &&
        request.port <= 65_535;
      const token = unlisted
        ? reportTokenOf(request.proxyAuthorization())
        : undefined;
      // The lists first: a destination on them is never asked about, so the
      // worker gateway's calls never wait on the authorizer.
      const asked =
        token === undefined || options.forwardAllow === undefined
          ? "unasked"
          : await askForward(
              socket,
              request,
              options.forwardAllow,
              { token, ...destination, client: state.remote },
              left,
            );
      if (asked === "answered") return;
      if (typeof asked === "object") {
        forwarded = asked;
        decision = {
          allowed: true,
          addresses: asked.addresses,
          scope: asked.grant.network,
        };
      } else {
        refuseUnlisted(socket, request, decision, unlisted, asked, token);
        return;
      }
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
    // Every address in the decision passed the same policy, so a dead first
    // answer (dual stack, round robin) is a reason to try the next one, not
    // to fail the request.
    const candidates = decision.addresses.slice(0, MAX_CONNECT_ATTEMPTS);
    let upstream: UpstreamAttempt | null = null;
    let dialled = "";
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
        return;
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
                headOnly: request.head.startsWith("HEAD "),
                keepOpen: () => reusable(socket),
              })
            : null,
        );
      } catch (error) {
        lastError = messageOf(error);
        if (closed()) return;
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
        return;
      }
      logger.info("Egress allowed", {
        address,
        host: request.host,
        method: request.kind,
        port: request.port,
        scope: decision.scope,
        ...(forwarded === null ? {} : { list: "workspace" }),
      });
      upstream = attempt;
      dialled = address;
      break;
    }
    if (upstream === null) {
      reply(socket, 502, `upstream connection failed: ${lastError}`);
      return;
    }
    if (forwarded !== null) {
      const fa = options.forwardAllow;
      if (fa === undefined) return;
      // A private row's address is judged once more by the installation's
      // hosts as told now, before the client is written anything: a
      // component may have taken it between the answer and the connect.
      if (forwarded.grant.recheck) {
        const refusal = await privateAgain(fa, forwarded, dialled);
        if (closed()) {
          upstream.abandon();
          return;
        }
        if (refusal !== null) {
          upstream.abandon();
          refuseForwarded(socket, request, refusal);
          return;
        }
      }
      state.unwatch = fa.watch(
        forwarded.question,
        forwarded.grant,
        dialled,
        (reason) => {
          logger.warn("Egress cut: the workspace no longer allows it", {
            host: request.host,
            port: request.port,
            reason,
          });
          drop(socket);
        },
      );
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
    upstream.adopt();
    enqueue(
      upstream.socket,
      state.toUpstream,
      new TextEncoder().encode(request.head),
    );
    releaseEarly(socket, upstream.socket);
  }

  /**
   * A destination off the lists, refused: answered with the lists' words,
   * and told to the authorizer's old denial path when no `/forward` answer
   * already put it on the session's refused list.
   */
  function refuseUnlisted(
    socket: Socket<ClientState>,
    request: ProxyRequest & { kind: "connect" | "forward" },
    decision: { failure: "denied" | "unresolved"; reason: string },
    unlisted: boolean,
    asked: "unasked" | "older" | "denied",
    token: string | undefined,
  ): void {
    const unresolved = decision.failure === "unresolved";
    logger.warn(unresolved ? "Egress lookup failed" : "Egress denied", {
      ...loggedHost(request.host, { reason: decision.reason }),
      method: request.kind,
      port: request.port,
      ...(asked === "unasked" ? {} : { asked }),
    });
    if (unresolved) {
      reply(socket, 502, decision.reason);
      return;
    }
    const destination = { host: request.host, port: request.port };
    // npm falls back from a GitHub tarball to `git clone` only on an
    // HTTP error, so a refusal answers rather than drops
    // (npm-git-dependency.test.ts). The host and port are the client's own
    // words back; the reason's text stays first for whoever matches it.
    reply(
      socket,
      403,
      unlisted
        ? `egress denied: ${decision.reason} (${describe(destination)})`
        : `egress denied: ${decision.reason}`,
    );
    // Only off a refused request, and only for the one refusal the
    // allowlist decides: an address the proxy never dials is no one's to
    // add. A `/forward` refusal was recorded where it was answered.
    if (
      token === undefined ||
      asked === "denied" ||
      options.reportDenial === undefined
    ) {
      return;
    }
    try {
      options.reportDenial({ token, ...destination });
    } catch (error) {
      logger.warn("Egress denial report failed", {
        ...destination,
        error: messageOf(error),
      });
    }
  }

  /**
   * Asks the workspace's allowed addresses about a destination off the
   * lists and judges it by the answer: the row's network alone, then the
   * installation's own hosts and the credential routes' addresses. A
   * destination it opens comes back; "answered" when the client has its
   * answer already.
   */
  async function askForward(
    socket: Socket<ClientState>,
    request: ProxyRequest & { kind: "connect" | "forward" },
    fa: ForwardAllow,
    question: ForwardQuestion,
    left: () => number,
  ): Promise<Forwarded | "answered" | "older" | "denied"> {
    const closed = (): boolean => socket.data.phase === "closed";
    const destination = { host: request.host, port: request.port };
    let answer: Awaited<ReturnType<ForwardAllow["ask"]>>;
    try {
      answer = await withDeadline(fa.ask(question), left(), "asking timed out");
    } catch (error) {
      answer = { kind: "unread", reason: messageOf(error) };
    }
    if (closed()) return "answered";
    if (answer.kind === "older") return "older";
    if (answer.kind === "deny") return "denied";
    if (answer.kind === "unread") {
      // Not a verdict on the destination: the client may ask again.
      reply(socket, 503, UNREAD, { "retry-after": "1" });
      return "answered";
    }
    const { grant } = answer;
    const only = [destination];
    let decision: Awaited<ReturnType<typeof decideEgress>>;
    try {
      // The row's network and nothing else: a public row's name must answer
      // public addresses, a private row's private ones.
      decision = await withDeadline(
        decideEgress(
          grant.network === "public"
            ? { allow: only, allowPrivate: [] }
            : { allow: [], allowPrivate: only },
          destination,
          resolve,
        ),
        left(),
        `looking up ${request.host} timed out`,
      );
    } catch (error) {
      if (!closed()) reply(socket, 504, messageOf(error));
      return "answered";
    }
    if (closed()) return "answered";
    if (!decision.allowed) {
      const unresolved = decision.failure === "unresolved";
      logger.warn(unresolved ? "Egress lookup failed" : "Egress denied", {
        ...loggedHost(request.host, { reason: decision.reason }),
        method: request.kind,
        port: request.port,
        list: "workspace",
      });
      reply(
        socket,
        unresolved ? 502 : 403,
        unresolved ? decision.reason : `egress denied: ${decision.reason}`,
      );
      return "answered";
    }
    let judge: Awaited<ReturnType<ForwardAllow["judge"]>>;
    try {
      judge = await withDeadline(
        fa.judge(question, grant),
        left(),
        "judging timed out",
      );
    } catch {
      judge = null;
    }
    if (closed()) return "answered";
    if (judge === null) {
      logger.warn("Egress denied", {
        host: request.host,
        port: request.port,
        reason: "the authorizer's addresses are unknown",
      });
      reply(socket, 503, UNREAD, { "retry-after": "1" });
      return "answered";
    }
    for (const address of decision.addresses) {
      const refusal = judge(address);
      if (refusal !== null) {
        refuseForwarded(socket, request, refusal);
        return "answered";
      }
    }
    return { question, grant, addresses: decision.addresses };
  }

  /** Why the private row's dialled address is refused now; null if not. */
  async function privateAgain(
    fa: ForwardAllow,
    forwarded: Forwarded,
    address: string,
  ): Promise<string | null> {
    const denied = await fa.deniedNow();
    if (denied === null) return UNREAD;
    const judge = await fa.judge(forwarded.question, {
      ...forwarded.grant,
      deny: denied,
    });
    return judge === null
      ? "the authorizer's addresses are unknown"
      : judge(address);
  }

  /** An allowed address the installation or a credential route holds. */
  function refuseForwarded(
    socket: Socket<ClientState>,
    request: ProxyRequest & { kind: "connect" | "forward" },
    reason: string,
  ): void {
    logger.warn("Egress denied", {
      host: request.host,
      method: request.kind,
      port: request.port,
      reason,
      list: "workspace",
    });
    if (reason === UNREAD) {
      reply(socket, 503, UNREAD, { "retry-after": "1" });
      return;
    }
    // The reason names addresses inside the installation: logged, not said.
    reply(
      socket,
      403,
      `egress denied: the destination is not reachable directly (${describe({ host: request.host, port: request.port })})`,
    );
  }

  function unwatch(state: ClientState): void {
    state.unwatch?.();
    state.unwatch = null;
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
      keepingUp = enqueue(upstream, state.toUpstream, pending);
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
   * Copies a chunk into the hello buffer, up to the cap. What does not fit
   * is still forwarded from `early` once the gate opens: a small hello
   * followed by early data in the same segment is a hello that fits, and
   * the verdict must not depend on how the socket cut the bytes. A hello
   * still incomplete once the buffer is full is what `inspectTunnel` drops.
   */
  function absorbHello(socket: Socket<ClientState>, chunk: Uint8Array): void {
    const state = socket.data;
    if (state.hello === null) return;
    const room = state.hello.byteLength - state.helloBytes;
    const take = chunk.subarray(0, Math.min(room, chunk.byteLength));
    state.hello.set(take, state.helloBytes);
    state.helloBytes += take.byteLength;
  }

  /**
   * The gate on a CONNECT tunnel: the client's first bytes have to be a
   * ClientHello for the authority it asked for. Every other outcome is a
   * drop, including a hello that never finishes — a check that lets the
   * unparseable through is a check that can be routed around.
   */
  function inspectTunnel(socket: Socket<ClientState>): void {
    const state = socket.data;
    const upstream = state.upstream;
    const host = state.tunnelHost;
    if (upstream === null || host === null || state.hello === null) return;
    const verdict = parseClientHelloSni(
      state.hello.subarray(0, state.helloBytes),
      state.helloCursor,
    );
    const refuse = (reason: string): void => {
      logger.warn("Dropping a tunnel whose ClientHello failed the gate", {
        host,
        reason,
      });
      drop(socket);
    };
    if (verdict.kind === "incomplete") {
      state.helloCursor = verdict.cursor;
      if (state.helloBytes >= state.hello.byteLength) {
        refuse(`no ClientHello within ${MAX_CLIENT_HELLO_BYTES} bytes`);
      }
      return;
    }
    if (verdict.kind === "reject") {
      refuse(verdict.reason);
      return;
    }
    // A TLS client does not send a server name for an IP literal (RFC 6066
    // §3), and an allowlist entry that is an address already pins the
    // address itself; there is nothing further for the name to bind. One
    // that does send a name is asking for something we did not judge.
    if (isIP(host) !== 0) {
      if (verdict.kind === "sni") {
        refuse(`server name ${verdict.host} sent to the address ${host}`);
        return;
      }
    } else if (verdict.kind === "no-sni") {
      refuse("ClientHello carries no server name");
      return;
    } else if (verdict.host.toLowerCase() !== host) {
      refuse(
        `server name ${verdict.host} is not the CONNECT authority ${host}`,
      );
      return;
    }
    clearHelloTimer(state);
    state.hello = null;
    state.phase = "piping";
    releaseEarly(socket, upstream);
  }

  /**
   * `answer` reads a forwarded exchange's answer on its way to the client
   * (response.ts); a tunnel's bytes are TLS and pass untouched.
   */
  function connectUpstream(
    client: Socket<ClientState>,
    address: string,
    port: number,
    timeoutMs: number,
    answer: ResponseRewriter | null,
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
    const key = `${address} ${port}`;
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
        refuseAnswer("closed before its response head was complete");
        return;
      }
      // The upstream closing is how a close-delimited response ends — but
      // the tail of that response may still be queued for a slow client.
      endClient();
    };
    const onError = (error: Error): void => {
      if (phase === "finished") return;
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
        if (phase === "abandoned") return;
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
    const kept = answer === null ? null : pool.take(key, handlers);
    if (kept !== null) return Promise.resolve(attempt(kept));
    const routed = pool.routed(handlers);
    const pending = dial({ hostname: address, port, socket: routed.handlers });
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

  /** Bounds a promise that has no deadline of its own; the loser is dropped. */
  function withDeadline<T>(
    pending: Promise<T>,
    ms: number,
    message: string,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), Math.max(0, ms));
      timer.unref();
    });
    return Promise.race([pending, deadline]).finally(() => {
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
    arm(socket, reason);
  }

  /**
   * The deadline measures a window with no progress, not the age of the
   * stall. A peer reading at a steady trickle can take longer than the
   * timeout to clear a full queue, and cutting it there would be the
   * truncation this exists to remove.
   */
  function arm(socket: Socket<ClientState>, reason: string): void {
    socket.data.stallBytes = owed(socket.data);
    socket.data.stallTimer = setTimeout(() => {
      if (owed(socket.data) < socket.data.stallBytes) {
        arm(socket, reason);
        return;
      }
      socket.data.stallTimer = undefined;
      logger.warn(reason);
      drop(socket);
    }, stallTimeoutMs);
  }

  function owed(state: ClientState): number {
    return state.toClient.bytes + state.toUpstream.bytes;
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

  function clearStallTimer(state: ClientState): void {
    if (state.stallTimer === undefined) return;
    clearTimeout(state.stallTimer);
    state.stallTimer = undefined;
  }

  function clearHelloTimer(state: ClientState): void {
    if (state.helloTimer === undefined) return;
    clearTimeout(state.helloTimer);
    state.helloTimer = undefined;
  }

  function clearHeadTimer(state: ClientState): void {
    if (state.headTimer === undefined) return;
    clearTimeout(state.headTimer);
    state.headTimer = undefined;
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
    headers: Readonly<Record<string, string>> = {},
  ): void {
    const body = `${message}\n`;
    socket.data.phase = "closed";
    clearHeadTimer(socket.data);
    socket.end(
      `HTTP/1.1 ${status} ${reasonPhrase(status)}\r\n` +
        "content-type: text/plain; charset=utf-8\r\n" +
        Object.entries(headers)
          .map(([name, value]) => `${name}: ${value}\r\n`)
          .join("") +
        `content-length: ${new TextEncoder().encode(body).byteLength}\r\n` +
        "connection: close\r\n\r\n" +
        body,
    );
  }

  logger.info("Egress proxy listening", {
    allow: options.policy.allow.map(describe),
    allow_private: options.policy.allowPrivate.map(describe),
    gateway: gateway === undefined ? null : describe(gateway),
    // What bounds the forward proxy: descriptors for how many connections,
    // memory for what they hold.
    max_connections: maxConnections,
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

// libc, not node:dns: Bun's node:dns answers from c-ares, which keeps a
// record for its TTL, and Docker's embedded DNS gives 600s, so an api, fake-git
// or LocalStack that restarts on a new address would be dialed at its old one
// for up to ten minutes. libc keeps no cache and asks every time (
// packages/system/src/fresh-lookup.ts, which this image cannot import).
export const systemResolver: EgressResolver = async (host) => {
  const entries = await Bun.dns.lookup(host, { backend: "libc" });
  return entries.map((entry) => entry.address);
};
