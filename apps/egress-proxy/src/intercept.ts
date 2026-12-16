import { isIP } from "node:net";
import type { Socket } from "bun";
import type { ProxyLogger } from "./logger.ts";
import type { ClientState } from "./proxy-state.ts";
import { clearHelloTimer } from "./proxy-state.ts";
import { MAX_CLIENT_HELLO_BYTES, parseClientHelloSni } from "./tls.ts";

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
  };
}
