import { isIP } from "node:net";
import { type AgentError, agentError } from "@werft-ai/contracts/agent-error";
import {
  type EntryRule,
  judgeEntryRequest,
  READ_ONLY_METHODS,
} from "@werft-ai/system/entry-rules";
import type { Socket } from "bun";
import {
  agentReply,
  isGitHubGraphql,
  SOON,
  toldHost,
  uncheckedReply,
} from "./agent-reply.ts";
import { withDeadline } from "./deadline.ts";
import {
  denialHintOf,
  type EgressDenial,
  type EgressDenialReason,
  egressTraceIdOf,
  reportedMethodOf,
} from "./denial-report.ts";
import type { LeafCerts } from "./leaf-certs.ts";
import type { ProxyLogger } from "./logger.ts";
import { INSPECTED_BYTES, TUNNEL_BYTES } from "./open-files.ts";
import { startReading, stopReading } from "./proxy-sockets.ts";
import type { ClientState, Inspected, UpstreamDialer } from "./proxy-state.ts";
import { clearHelloTimer } from "./proxy-state.ts";
import type { ProxyRequest } from "./request.ts";
import { MAX_CLIENT_HELLO_BYTES, parseClientHelloSni } from "./tls.ts";
import { type TellAgent, tellCertificateRefused } from "./told-report.ts";
import type {
  UnlistedOpen,
  UnlistedReply,
  UnlistedRequest,
} from "./unlisted.ts";

/**
 * Copies a chunk into the hello buffer, up to the cap. What does not fit
 * is still forwarded from `early` once the gate opens: a small hello
 * followed by early data in the same segment is a hello that fits, and
 * the verdict must not depend on how the socket cut the bytes. A hello
 * still incomplete once the buffer is full is what `inspectTunnel` drops.
 */
export function absorbHello(
  socket: Socket<ClientState>,
  chunk: Uint8Array,
): void {
  const state = socket.data;
  if (state.hello === null) return;
  const room = state.hello.byteLength - state.helloBytes;
  const take = chunk.subarray(0, Math.min(room, chunk.byteLength));
  state.hello.set(take, state.helloBytes);
  state.helloBytes += take.byteLength;
}

export function createHelloGate(deps: {
  logger: ProxyLogger;
  drop: (socket: Socket<ClientState>) => void;
  releaseEarly: (
    socket: Socket<ClientState>,
    upstream: Socket<undefined>,
  ) => void;
}) {
  const { logger, drop, releaseEarly } = deps;
  /**
   * The gate on a CONNECT tunnel: the client's first bytes have to be a
   * ClientHello for the authority it asked for. Every other outcome is a
   * drop, including a hello that never finishes — a check that lets the
   * unparseable through is a check that can be routed around.
   */
  return function inspectTunnel(socket: Socket<ClientState>): void {
    const state = socket.data;
    const upstream = state.upstream;
    const host = state.tunnelHost;
    if (host === null || state.hello === null) return;
    if (upstream === null && state.inspect === null) return;
    const verdict = parseClientHelloSni(
      state.hello.subarray(0, state.helloBytes),
      state.helloCursor,
    );
    const refuse = (reason: string): void => {
      logger.warn("Dropping a tunnel whose ClientHello failed the gate", {
        host,
        reason,
      });
      state.asked?.refused({ kind: "address", host });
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
    state.hello = null;
    // Read here, the hello is all this socket is heard for: the TLS that
    // was started on it takes the same bytes, and its handshake is awaited.
    if (state.inspect !== null) {
      state.inspect.named = true;
      return;
    }
    if (upstream === null) return;
    clearHelloTimer(state);
    state.phase = "piping";
    releaseEarly(socket, upstream);
  };
}

export type ReadTarget = {
  host: string;
  port: number;
  /** The attempt's egress trace ID; without one nothing is reported. */
  token: string | undefined;
  /** The attempt only reads: no writing method, whatever the rules allow. */
  readsOnly?: true | undefined;
};

type ReadDeps = {
  logger: ProxyLogger;
  report?: ((denial: EgressDenial) => void) | undefined;
};

function reportRead(
  deps: ReadDeps,
  target: ReadTarget,
  told: Omit<EgressDenial, "token" | "host" | "port">,
): void {
  const { token, host, port } = target;
  if (token === undefined || deps.report === undefined) return;
  try {
    deps.report({ token, host, port, ...told });
  } catch (error) {
    deps.logger.warn("Egress denial report failed", {
      host,
      port,
      error,
    });
  }
}

/**
 * A request this proxy read, plain or inside TLS it ended, judged by its
 * address's entry rules and then, for an attempt that only reads, by its
 * methods: null when they let it through, else the client's answer, logged
 * and reported already. Never the path, in the line or the report: some carry
 * secrets. A request that asks to leave HTTP is refused whatever the rules
 * say, since nothing after the switch could be read.
 */
export function refuseRead(
  deps: ReadDeps,
  target: ReadTarget,
  rules: readonly EntryRule[],
  request: {
    methods: readonly string[];
    path: string;
    rawPath: string;
    upgrade?: boolean;
  },
): UnlistedReply | null {
  const { methods, path, rawPath } = request;
  const asked = { host: target.host, path };
  const refuse = (
    reason: EgressDenialReason,
    error: AgentError,
    method = methods[0],
  ): UnlistedReply => {
    deps.logger.info("Egress denied", {
      host: target.host,
      port: target.port,
      method: methods[0],
      reason,
      list: "workspace",
    });
    const hint =
      reason === "method" || reason === "blocked" || reason === "path"
        ? denialHintOf(methods[0], path)
        : undefined;
    reportRead(deps, target, {
      reason,
      ...reportedMethodOf(method),
      ...(hint === undefined ? {} : { hint }),
    });
    return agentReply(403, error, { asked });
  };
  const host = toldHost(target);
  if (request.upgrade === true) {
    return refuse(
      "websocket",
      agentError("CONNECTION_UPGRADE_REFUSED", { fill: { host } }),
    );
  }
  const verdict = judgeEntryRequest(rules, { methods, path, rawPath });
  if (verdict.pass) {
    const writing = methods.find(
      (method) => !(READ_ONLY_METHODS as readonly string[]).includes(method),
    );
    if (!target.readsOnly || writing === undefined) return null;
    return refuse(
      "look_around",
      isGitHubGraphql(asked)
        ? agentError("GRAPHQL_LOOK_AROUND")
        : agentError("ADDRESS_LOOK_AROUND", { fill: { host } }),
      writing,
    );
  }
  const failing =
    methods.find(
      (method) =>
        !judgeEntryRequest(rules, { methods: [method], path, rawPath }).pass,
    ) ?? methods[0];
  const notAllowed = agentError("REQUEST_NOT_ALLOWED", {
    fill: { method: failing ?? "", host },
  });
  switch (verdict.reason) {
    case "method":
    case "blocked":
      return refuse(verdict.reason, notAllowed, failing);
    case "path":
      return refuse(verdict.reason, notAllowed);
    case "traversal":
      return refuse(
        verdict.reason,
        agentError("REQUEST_PATH_UNCLEAR", { fill: { host } }),
      );
    case "rule_error":
      return refuse(
        verdict.reason,
        agentError("ADDRESS_NOT_READABLE", { fill: { host } }),
      );
  }
}

/**
 * Bun starts TLS on a socket a listener accepted as it does on one it
 * dialled, handing back the socket it was (which goes on hearing the bytes
 * as they came) and the one that reads and writes inside the TLS.
 *
 * ponytail: `bun-types` declares `upgradeTLS` for a dialled socket alone;
 * the accepted side is verified against Bun 1.4.5 by `a socket this proxy
 * accepted is upgraded as the TLS server` (intercept.test.ts). If a Bun
 * upgrade breaks it, node:tls's `TLSSocket` over a duplex is the other way.
 */
type Upgradable = {
  upgradeTLS(options: {
    data: ClientState;
    tls: { key: string; cert: string };
    socket: {
      data(socket: Socket<ClientState>, chunk: Uint8Array): void;
      drain(socket: Socket<ClientState>): void;
      close(socket: Socket<ClientState>): void;
      error(socket: Socket<ClientState>, error: Error): void;
      handshake(socket: Socket<ClientState>, success: boolean): void;
    };
  }): [Socket<ClientState>, Socket<ClientState>];
};

/** What an inspected connection takes of the connections' bytes over a tunnel. */
export const INSPECTED_EXTRA_BYTES = INSPECTED_BYTES - TUNNEL_BYTES;

export type InterceptDeps = ReadDeps & {
  tell?: TellAgent | undefined;
  leaves: LeafCerts;
  handshakeTimeoutMs: number;
  /** Waited out between a 200 and the TLS that starts behind it. */
  tunnelTaken(): Promise<unknown>;
  /**
   * The bytes an inspected connection holds over a tunnel's, given back by
   * the release that comes; null once `gone` aborts or none may wait.
   */
  room(gone: AbortSignal): Promise<(() => void) | null>;
  drop(socket: Socket<ClientState>): void;
  /** How the client's socket is heard: the TLS socket is heard the same. */
  heard: {
    data(socket: Socket<ClientState>, chunk: Uint8Array): void;
    drain(socket: Socket<ClientState>): void;
    close(socket: Socket<ClientState>): void;
    error(socket: Socket<ClientState>, error: Error): void;
  };
  /** The TLS stands: the socket's first request head is awaited. */
  ready(socket: Socket<ClientState>): void;
};

let inspectedCount = 0;

export const UNVERIFIED = "the upstream's certificate could not be verified";

/**
 * Dials an inspected connection's upstream with TLS and hands it over only
 * once its certificate is verified for `host`, against the public roots:
 * whatever the client turned off of its own checks, this one stands, and
 * nothing is written to an upstream that fails it.
 */
export function dialVerified(
  dial: UpstreamDialer,
  to: Parameters<UpstreamDialer>[0],
  host: string,
): Promise<Socket<undefined>> {
  const shake = Promise.withResolvers<void>();
  shake.promise.catch(() => undefined);
  return dial({
    ...to,
    tls: { serverName: host },
    socket: {
      ...to.socket,
      close(socket, error) {
        shake.reject(new Error("the upstream closed during its handshake"));
        return to.socket.close?.(socket, error);
      },
      handshake(_socket, verified) {
        if (verified) shake.resolve();
        else shake.reject(new Error(UNVERIFIED));
      },
    },
  }).then(async (socket) => {
    await shake.promise.catch((error: unknown) => {
      socket.end();
      throw error;
    });
    return socket;
  });
}

/**
 * Ends the TLS of a CONNECT whose address has entry rules, in place of the
 * tunnel: the leaf for its host is in hand before the 200, the ClientHello
 * still has to name the authority (`createHelloGate`), and from the
 * handshake on the socket inside the TLS is the client's socket, its
 * requests read as a plain request's are. Nothing is dialled here.
 */
export function createInterceptor(deps: InterceptDeps) {
  const { logger, drop } = deps;

  /** The client was shown the certificate and did not finish: told once. */
  function handshakeFailed(state: ClientState, why: string): void {
    const inspect = state.inspect;
    if (inspect === null || !inspect.named || inspect.failed) return;
    inspect.failed = true;
    state.asked?.refused({ kind: "address", host: inspect.host });
    logger.warn("An inspected connection's TLS handshake failed", {
      host: inspect.host,
      port: inspect.port,
      reason: why,
    });
    reportRead(deps, inspect, { reason: "tls_handshake_failed" });
    tellCertificateRefused(deps.logger, deps.tell, inspect);
  }

  /**
   * A request read inside the TLS, judged by its connection's rules; by the
   * blocks alone where the authorizer is asked beyond the allows.
   */
  function refuse(
    inspect: Inspected,
    request: UnlistedRequest & { upgrade?: true },
  ): UnlistedReply | null {
    const { methods = [], path = "", rawPath = "" } = request;
    return refuseRead(
      deps,
      { ...inspect, readsOnly: inspect.opened.readsOnly },
      inspect.opened.connection?.asksBeyondRules === true
        ? [
            { kind: "allow", methods: null, pathPatterns: [] },
            ...inspect.rules.filter(({ kind }) => kind === "block"),
          ]
        : inspect.rules,
      { methods, path, rawPath, upgrade: request.upgrade === true },
    );
  }

  async function begin(
    socket: Socket<ClientState>,
    request: Extract<ProxyRequest, { kind: "connect" }>,
    opened: UnlistedOpen,
    rules: readonly EntryRule[],
    left: () => number,
  ): Promise<UnlistedReply | null> {
    const state = socket.data;
    const closed = (): boolean => socket.data.phase === "closed";
    const { host, port } = request;
    const gone = new AbortController();
    state.wait = gone;
    const timer = setTimeout(() => gone.abort(), Math.max(0, left()));
    const extra = await deps.room(gone.signal);
    clearTimeout(timer);
    if (state.wait === gone) state.wait = null;
    const slot = state.slot;
    if (closed() || slot === null) {
      extra?.();
      return null;
    }
    if (extra === null) {
      return agentReply(503, agentError("WERFT_BUSY"), { head: SOON });
    }
    const leaf = await withDeadline(
      deps.leaves.get(host),
      left(),
      "the certificate took too long",
    ).catch(() => null);
    if (closed()) {
      extra();
      return null;
    }
    if (leaf === null || leaf === "refused") {
      extra();
      logger.warn("Egress denied", {
        host,
        port,
        method: "connect",
        reason: leaf === null ? "leaf_unread" : "leaf_refused",
        list: "workspace",
      });
      return leaf === null
        ? uncheckedReply(request, { unanswered: true })
        : agentReply(
            403,
            agentError("ADDRESS_NOT_READABLE", {
              fill: { host: toldHost(request) },
            }),
          );
    }
    state.slot = () => {
      extra();
      slot();
    };
    // What came behind the CONNECT was read off the socket already, and
    // cannot be handed to the TLS that starts on it now.
    if (state.early.length > 0) {
      logger.warn("Dropping an inspected connection that sent before its 200", {
        host,
        port,
      });
      drop(socket);
      return null;
    }
    inspectedCount += 1;
    state.inspect = {
      host,
      port,
      proxyAuthorization: request.proxyAuthorization,
      rules,
      decision: opened.decision,
      opened,
      token: egressTraceIdOf(request.proxyAuthorization()),
      named: false,
      shaken: false,
      failed: false,
      settled: new Set(),
      id: inspectedCount,
    };
    const inspect = state.inspect;
    state.phase = "inspecting";
    state.tunnelHost = host;
    state.hello = new Uint8Array(MAX_CLIENT_HELLO_BYTES);
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    // Node drops a connection that has something to read before its request
    // is written, and the TLS here answers sooner than any upstream would.
    // What the client sends meanwhile stays in the kernel.
    stopReading(socket);
    await deps.tunnelTaken();
    if (closed()) return null;
    // No ALPN is offered, so the client speaks HTTP/1.1.
    const [, secure] = (socket as unknown as Upgradable).upgradeTLS({
      data: state,
      tls: { key: deps.leaves.key, cert: leaf.cert },
      socket: {
        data(secure, chunk) {
          // Nothing is read as a request before the handshake's verdict.
          if (state.phase === "inspecting") drop(secure);
          else deps.heard.data(secure, chunk);
        },
        drain: deps.heard.drain,
        // The TLS's own word that it ended unfinished: the socket it was
        // started on may hear the close before the handshake's last bytes
        // are read.
        close(secure) {
          if (!inspect.shaken) handshakeFailed(state, "the client left");
          deps.heard.close(secure);
        },
        error: deps.heard.error,
        handshake(secure, success) {
          inspect.shaken = success && inspect.named;
          if (state.phase !== "inspecting") return;
          if (!inspect.shaken) {
            handshakeFailed(state, "the client did not finish it");
            drop(secure);
            return;
          }
          clearHelloTimer(state);
          deps.ready(secure);
        },
      },
    });
    state.helloTimer = setTimeout(() => {
      if (state.phase !== "inspecting") return;
      handshakeFailed(
        state,
        `not finished within ${deps.handshakeTimeoutMs}ms`,
      );
      drop(secure);
    }, deps.handshakeTimeoutMs);
    startReading(socket);
    return null;
  }

  return { begin, refuse };
}
