/** What the forward proxy allows a connection when nobody says (proxy.ts). */

export const MAX_HEAD_BYTES = 16 * 1024;
export const DEFAULT_MAX_BUFFERED_BYTES = 4 * 1024 * 1024;
export const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
/**
 * The whole of one dispatch: the name lookup plus every connect attempt. It
 * bounds how long a client can hold its slot, which matters because the slot
 * is only returned once the dispatch settles — an OS resolver that never
 * answers would otherwise retire the slot for good.
 */
export const DEFAULT_DISPATCH_TIMEOUT_MS = 20_000;
export const DEFAULT_HEAD_TIMEOUT_MS = 15_000;
/**
 * How long a CONNECT client has, after `200`, to finish its ClientHello.
 * Past its request head nothing else reaps a connection, so a client that
 * takes the tunnel and never speaks would otherwise hold its slot for good.
 */
export const DEFAULT_HANDSHAKE_TIMEOUT_MS = 15_000;
/**
 * What a client is given to write its request behind a 200 before the TLS this
 * proxy ends answers it. Twice what no connection was cut off at.
 */
export const TUNNEL_TAKEN_MS = 10;
/**
 * How long a peer may leave a queue over its cap before the pair is dropped.
 * Pausing the fast side answers a peer that is merely slow; this answers one
 * that has stopped reading altogether, which nothing else reaps once the
 * connection is past its head.
 */
export const DEFAULT_STALL_TIMEOUT_MS = 30_000;
/**
 * What every connection's queues together may hold when nobody says: the
 * memory the body rooms are solved beside (request-bodies.ts).
 */
export const DEFAULT_QUEUE_ROOM_BYTES = 2048 * 1024 * 1024;
export const DEFAULT_MAX_CONNECTIONS_PER_CLIENT = 32;
/** A destination resolving to more addresses than this is not tried further. */
export const MAX_CONNECT_ATTEMPTS = 4;
/** A request read inside TLS this proxy ended, let through: nothing is marked. */
export const OPEN = { kind: "open", mark: undefined } as const;
/** Past this a request that meets a closed kept connection is answered 502. */
export const MAX_RESEND_BYTES = MAX_HEAD_BYTES;
