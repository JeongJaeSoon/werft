import type { Socket } from "bun";

/**
 * How long an idle upstream connection waits for the next forwarded request
 * to its address. Well inside the API's idle clock (10 s, which Bun rounds
 * to ~4 s ticks, so ~8 s at the earliest): the upstream should never be the
 * one to close a connection the proxy is about to reuse.
 */
export const UPSTREAM_IDLE_MS = 4_000;

export type UpstreamHandlers = {
  /** `error` when the connection broke rather than being closed. */
  close(socket: Socket<undefined>, error?: Error): void;
  data(socket: Socket<undefined>, chunk: Uint8Array): void;
  drain(socket: Socket<undefined>): void;
  error(socket: Socket<undefined>, error: Error): void;
};

/**
 * Upstream connections a forwarded exchange left open, by dialled address
 * and port, for the next exchange to the same place. Without it every
 * forwarded request is a fresh loopback connection whose TIME_WAIT holds an
 * ephemeral port for a minute, and a few hundred workers' heartbeats run the
 * ports out.
 *
 * Bun fixes a socket's handlers when it is dialled, so the handlers a socket
 * is dialled with call whichever exchange holds it now.
 */
export type UpstreamPool = {
  /** Handlers to dial with; `opened` makes the socket one `park` can keep. */
  routed(first: UpstreamHandlers): {
    handlers: UpstreamHandlers;
    opened(socket: Socket<undefined>): void;
  };
  /** The most recently parked connection to `key`, now `handlers`'s. */
  take(key: string, handlers: UpstreamHandlers): Socket<undefined> | null;
  park(key: string, socket: Socket<undefined>): void;
  closeAll(): void;
};

export function createUpstreamPool(
  idleMs: number = UPSTREAM_IDLE_MS,
): UpstreamPool {
  const idle = new Map<string, Socket<undefined>[]>();
  const timers = new Map<Socket<undefined>, ReturnType<typeof setTimeout>>();
  const reroute = new WeakMap<
    Socket<undefined>,
    (next: UpstreamHandlers) => void
  >();
  const evict = (key: string, socket: Socket<undefined>): void => {
    clearTimeout(timers.get(socket));
    timers.delete(socket);
    const sockets = idle.get(key);
    if (sockets === undefined) return;
    const at = sockets.indexOf(socket);
    if (at >= 0) sockets.splice(at, 1);
    if (sockets.length === 0) idle.delete(key);
  };
  return {
    routed(first) {
      let route = first;
      return {
        handlers: {
          close: (socket, error) => route.close(socket, error),
          data: (socket, chunk) => route.data(socket, chunk),
          drain: (socket) => route.drain(socket),
          error: (socket, error) => route.error(socket, error),
        },
        opened(socket) {
          reroute.set(socket, (next) => {
            route = next;
          });
        },
      };
    },
    take(key, handlers) {
      const socket = idle.get(key)?.at(-1);
      if (socket === undefined) return null;
      evict(key, socket);
      reroute.get(socket)?.(handlers);
      return socket;
    },
    park(key, socket) {
      const rebind = reroute.get(socket);
      if (rebind === undefined) {
        socket.end();
        return;
      }
      // Nothing an idle upstream sends answers anyone.
      const drop = (): void => {
        evict(key, socket);
        socket.end();
      };
      rebind({
        close: () => evict(key, socket),
        data: drop,
        drain: () => undefined,
        error: () => evict(key, socket),
      });
      const timer = setTimeout(drop, idleMs);
      timer.unref();
      timers.set(socket, timer);
      idle.set(key, [...(idle.get(key) ?? []), socket]);
    },
    closeAll() {
      for (const [key, sockets] of [...idle]) {
        for (const socket of [...sockets]) {
          evict(key, socket);
          socket.end();
        }
      }
    },
  };
}
