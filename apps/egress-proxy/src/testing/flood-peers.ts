/**
 * Both ends of CONNECT tunnels through a proxy, in a process of their own so
 * that what they do to their sockets is not done to the proxy's. An end
 * sends only once told to, and reads nothing until told to, which leaves the
 * proxy holding whatever it accepted. Once reading, each end checks that
 * what arrives is the other end's stream, whole and in order.
 *
 * The upstream's port is open to every process on the host, and on a runner
 * something else does dial it: a retry another test file left running, to a
 * port its own server gave back and this listener was then given. So a
 * connection there is a tunnel's end only once the tunnel's hello has come
 * through it, which is all the upstream reads before it is told to. One that
 * sends anything else is hung up on; what it sent and its closing are not
 * the proxy's doing.
 *
 * Sending is paced, a little every millisecond: Bun 1.3.14 hands a backlog
 * to the data handler in one go whether or not the handler paused the
 * socket, and a proxy cannot refuse bytes it has been handed. Paced, each of
 * the proxy's reads is small, and what it queues is its own doing.
 *
 * Usage: bun flood-peers.ts TUNNELS CLIENT_BYTES UPSTREAM_BYTES HELLO_HEX
 * Prints the upstream's port, then answers each line of stdin with one line:
 *   <proxy port>            opens the tunnels                    -> open
 *   send client|upstream    that side starts sending             -> ok
 *   read client|upstream    that side reads all it is owed       -> ok
 *   report                  what each end received               -> JSON
 */
import type { Socket } from "bun";

const [tunnels, clientBytes, upstreamBytes] = process.argv
  .slice(2, 5)
  .map(Number) as [number, number, number];
const hello = Buffer.from(process.argv[5] ?? "", "hex");
const HEAD_200 = "HTTP/1.1 200 Connection Established\r\n\r\n";
const PACE_BYTES = 16 * 1024;
const PERIOD = 251;
/** Byte `n` of every stream is `n % PERIOD`, so a gap or a swap shows. */
const pattern = Uint8Array.from(
  { length: PERIOD * 256 },
  (_, index) => index % PERIOD,
);

type End = {
  /** Bytes ahead of the stream that are not part of it. */
  skip: number;
  received: number;
  outOfOrder: number;
  sending: boolean;
  /** The last write came back short; nothing more until the drain. */
  full: boolean;
  sent: number;
  toSend: number;
  reading: boolean;
};
type Side = { ends: Socket<End>[]; owed: number; read: (() => void) | null };

const sides: { client: Side; upstream: Side } = {
  client: { ends: [], owed: upstreamBytes, read: null },
  upstream: { ends: [], owed: clientBytes, read: null },
};

function end(skip: number, toSend: number): End {
  return {
    skip,
    received: 0,
    outOfOrder: 0,
    sending: false,
    full: false,
    sent: 0,
    toSend,
    reading: false,
  };
}

type Reader = { pause(): boolean; resume(): boolean };
const reader = (socket: Socket<End>) => socket as unknown as Reader;

/**
 * Stops the socket's reading. A short write turns a Bun socket's reading
 * back on, and only a resume makes the next pause count; see `stopped` in
 * proxy-sockets.ts.
 */
function hold(socket: Socket<End>): void {
  if (socket.data.reading) return;
  reader(socket).resume();
  reader(socket).pause();
}

function send(socket: Socket<End>): void {
  const state = socket.data;
  if (!state.sending || state.full || state.sent >= state.toSend) return;
  const from = state.sent % PERIOD;
  const block = pattern.subarray(
    from,
    from + Math.min(PACE_BYTES, state.toSend - state.sent),
  );
  const written = Math.max(0, socket.write(block));
  state.sent += written;
  state.full = written < block.byteLength;
  hold(socket);
}

function take(side: Side, socket: Socket<End>, chunk: Uint8Array): void {
  const state = socket.data;
  let bytes = chunk;
  if (state.skip > 0) {
    const skipped = Math.min(state.skip, bytes.byteLength);
    state.skip -= skipped;
    bytes = bytes.subarray(skipped);
  }
  for (let index = 0; index < bytes.byteLength; index += 1) {
    if (bytes[index] !== state.received % PERIOD) state.outOfOrder += 1;
    state.received += 1;
  }
  settle(side);
}

/** Answers `read` once every end of the side has all it is owed. */
function settle(side: Side): void {
  if (side.read === null) return;
  if (side.ends.some((socket) => socket.data.received < side.owed)) return;
  side.read();
  side.read = null;
}

/** A tunnel the proxy refused or cut is an answer too, not a hang. */
function fail(reason: string): void {
  console.log(JSON.stringify({ error: reason }));
  process.exit(1);
}

/**
 * Connections to the upstream that have not shown whose they are yet, by
 * how much of the hello each has sent.
 */
const unknown = new Map<Socket<End>, number>();
/** Run once the upstream has an end for every tunnel. */
let allKnown: (() => void) | null = null;

/** Makes the connection a tunnel's end at the hello's last byte. */
function greet(socket: Socket<End>, chunk: Uint8Array): void {
  const sent = unknown.get(socket);
  // Hung up on already.
  if (sent === undefined) return;
  const head = chunk.subarray(0, hello.byteLength - sent);
  if (head.some((byte, index) => byte !== hello[sent + index])) {
    unknown.delete(socket);
    socket.end();
    return;
  }
  if (sent + head.byteLength < hello.byteLength) {
    unknown.set(socket, sent + head.byteLength);
    return;
  }
  unknown.delete(socket);
  sides.upstream.ends.push(socket);
  hold(socket);
  take(sides.upstream, socket, chunk.subarray(head.byteLength));
  if (sides.upstream.ends.length === tunnels) allKnown?.();
}

const upstream = Bun.listen<End>({
  hostname: "127.0.0.1",
  port: 0,
  socket: {
    open(socket) {
      socket.data = end(0, upstreamBytes);
      unknown.set(socket, 0);
    },
    drain(socket) {
      socket.data.full = false;
    },
    data(socket, chunk) {
      if (sides.upstream.ends.includes(socket)) {
        take(sides.upstream, socket, chunk);
      } else {
        greet(socket, chunk);
      }
    },
    close(socket) {
      unknown.delete(socket);
      if (sides.upstream.ends.includes(socket)) {
        fail("the proxy closed an upstream connection");
      }
    },
    error() {},
  },
});
console.log(String(upstream.port));

setInterval(() => {
  sides.client.ends.forEach(send);
  sides.upstream.ends.forEach(send);
}, 1);
function openTunnel(proxyPort: number): Promise<void> {
  return new Promise((opened) => {
    void Bun.connect<End>({
      hostname: "127.0.0.1",
      port: proxyPort,
      data: end(HEAD_200.length, clientBytes),
      socket: {
        open(socket) {
          socket.write(
            `CONNECT tunnel.test:${upstream.port} HTTP/1.1\r\n` +
              `Host: tunnel.test:${upstream.port}\r\n\r\n`,
          );
        },
        data(socket, chunk) {
          if (!sides.client.ends.includes(socket)) {
            const head = Buffer.from(chunk).toString("latin1");
            if (!head.startsWith("HTTP/1.1 200")) fail(head.slice(0, 80));
            sides.client.ends.push(socket);
            socket.write(hello);
            hold(socket);
            opened();
          }
          take(sides.client, socket, chunk);
        },
        drain(socket) {
          socket.data.full = false;
        },
        close() {
          fail("the proxy closed a client connection");
        },
        error() {},
      },
    });
  });
}

const input = Bun.stdin.stream().getReader();
let typed = "";
async function line(): Promise<string> {
  while (!typed.includes("\n")) {
    const { done, value } = await input.read();
    if (done) process.exit(0);
    typed += new TextDecoder().decode(value);
  }
  const cut = typed.indexOf("\n");
  const text = typed.slice(0, cut);
  typed = typed.slice(cut + 1);
  return text;
}

const proxyPort = Number(await line());
for (let n = 0; n < tunnels; n += 1) await openTunnel(proxyPort);
// Every client has sent its hello; open once each has reached its upstream.
await new Promise<void>((known) => {
  if (sides.upstream.ends.length === tunnels) known();
  else allKnown = known;
});
console.log("open");

for (;;) {
  const [verb, name] = (await line()).split(" ");
  if (verb === "report") break;
  const side =
    name === "client" || name === "upstream" ? sides[name] : undefined;
  if (side === undefined) fail(`no such side ${name}`);
  else if (verb === "send") {
    for (const socket of side.ends) socket.data.sending = true;
  } else {
    await new Promise<void>((read) => {
      side.read = read;
      for (const socket of side.ends) {
        socket.data.reading = true;
        reader(socket).resume();
      }
      // An end owed nothing has nothing to wait for.
      settle(side);
    });
  }
  console.log("ok");
}
const received = (side: Side): number[] =>
  side.ends.map((socket) => socket.data.received);
const outOfOrder = (side: Side): number =>
  side.ends.reduce((total, socket) => total + socket.data.outOfOrder, 0);
console.log(
  JSON.stringify({
    clientReceived: received(sides.client),
    upstreamReceived: received(sides.upstream),
    outOfOrder: outOfOrder(sides.client) + outOfOrder(sides.upstream),
  }),
);
process.exit(0);
