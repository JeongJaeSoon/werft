import { describe, expect, test } from "bun:test";
import { clientHello } from "@werft-ai/testkit/tls-client-hello";
import { createProxyLogger } from "./logger.ts";
import { startEgressProxy } from "./proxy.ts";

/**
 * What the proxy holds for peers that are not reading, while both ends of a
 * tunnel send. A socket that is written to while its reading is stopped is
 * the case Bun gets wrong (see `stopped` in proxy-sockets.ts): the queue then took
 * everything that end had to send, one tunnel being enough to take the
 * proxy's memory, and with it every session's route out.
 *
 * Each scene has one end send first, 24 MiB to a peer that does not read,
 * and the other end then send 16 MiB back. What is queued is read three
 * times: with the first end alone sending, with both sending, and once the
 * first end has read all 16 MiB while its own 24 MiB still has nowhere to
 * go. That last one is every write the proxy makes to a socket it is not
 * reading.
 */
const FLOOR = 1024 * 1024;
const FIRST_BYTES = 24 * 1024 * 1024;
const SECOND_BYTES = 16 * 1024 * 1024;

type Side = "client" | "upstream";

async function flood(
  tunnels: number,
  first: Side,
  options: {
    /** What all the queues together may hold; each its own floor without. */
    room?: number;
    /** Run once the first end's flood has stopped moving. */
    whileHeld?: (proxyPort: number) => Promise<void>;
    /** Destinations `whileHeld` reaches, beside the tunnels' upstream. */
    also?: { host: string; port: number }[];
  } = {},
): Promise<{
  /** Queued with only the first end sending, nobody reading. */
  oneWay: number;
  /** Queued with both ends sending, nobody reading. */
  bothWays: number;
  /** Queued once the first end has read all it was owed. */
  firstStillHeld: number;
  /** What each end received, once both had read everything. */
  received: unknown;
  /** Queued once the peers have gone. */
  afterwards: number;
}> {
  const second: Side = first === "client" ? "upstream" : "client";
  const hello = clientHello({ serverNames: ["tunnel.test"] });
  const peers = Bun.spawn(
    [
      process.execPath,
      new URL("./testing/flood-peers.ts", import.meta.url).pathname,
      String(tunnels),
      String(first === "client" ? FIRST_BYTES : SECOND_BYTES),
      String(first === "client" ? SECOND_BYTES : FIRST_BYTES),
      Buffer.from(hello).toString("hex"),
    ],
    { stderr: "inherit", stdin: "pipe", stdout: "pipe" },
  );
  const answers = peers.stdout.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const answer = async (): Promise<string> => {
    while (!text.includes("\n")) {
      const { done, value } = await answers.read();
      if (done) throw new Error(`the peers ended after ${text}`);
      text += decoder.decode(value, { stream: true });
    }
    const end = text.indexOf("\n");
    const line = text.slice(0, end);
    text = text.slice(end + 1);
    return line;
  };
  const tell = (command: string): Promise<string> => {
    peers.stdin.write(`${command}\n`);
    peers.stdin.flush();
    return answer();
  };
  const upstreamPort = Number(await answer());
  // On a runner the upstream's port is dialled by more than the proxy: a
  // retry an earlier test file left running, to a port its own server gave
  // back and the peers were then given. It sends its request, waits, and
  // leaves while the scene runs. The peers are to take it for no tunnel's
  // end, and its leaving for no doing of the proxy's.
  const stranger = await Bun.connect({
    hostname: "127.0.0.1",
    port: upstreamPort,
    socket: {
      data() {},
      open(socket) {
        socket.write("POST /usage HTTP/1.1\r\nhost: 127.0.0.1\r\n\r\n");
      },
    },
  });
  const proxy = await startEgressProxy({
    selfAddresses: () => [],
    logger: createProxyLogger("error", () => undefined),
    maxBufferedBytes: FLOOR,
    ...(options.room === undefined ? {} : { queueRoomBytes: options.room }),
    policy: {
      allow: [],
      allowPrivate: [
        { host: "tunnel.test", port: upstreamPort },
        ...(options.also ?? []),
      ],
    },
    port: 0,
    resolve: async () => ["127.0.0.1"],
  });
  /**
   * What is queued once it has stopped moving, with `directions` of them
   * stopped. It has to get near that many floors first: nothing is queued,
   * and so nothing moves, while the kernel still has room for what an end
   * sends.
   */
  const level = async (directions: number): Promise<number> => {
    const deadline = Date.now() + 20_000;
    const near = Math.min(
      directions * (FLOOR - 128 * 1024),
      (options.room ?? Number.POSITIVE_INFINITY) - 128 * 1024,
    );
    while (proxy.queuedBytes() <= near && Date.now() < deadline) {
      await Bun.sleep(10);
    }
    let seen = proxy.queuedBytes();
    let since = Date.now();
    while (Date.now() - since < 500) {
      await Bun.sleep(10);
      const now = proxy.queuedBytes();
      if (now === seen) continue;
      seen = now;
      since = Date.now();
    }
    return seen;
  };
  try {
    expect(await tell(String(proxy.port))).toBe("open");
    expect(await tell(`send ${first}`)).toBe("ok");
    const oneWay = await level(tunnels);
    await options.whileHeld?.(proxy.port);
    expect(await tell(`send ${second}`)).toBe("ok");
    const bothWays = await level(2 * tunnels);
    expect(await tell(`read ${first}`)).toBe("ok");
    const firstStillHeld = await level(tunnels);
    stranger.end();
    expect(await tell(`read ${second}`)).toBe("ok");
    const received: unknown = JSON.parse(await tell("report"));
    expect(await peers.exited).toBe(0);
    // The peers are gone, and what was queued for them goes with them.
    for (let n = 0; n < 100 && proxy.queuedBytes() > 0; n += 1) {
      await Bun.sleep(10);
    }
    return {
      oneWay,
      bothWays,
      firstStillHeld,
      received,
      afterwards: proxy.queuedBytes(),
    };
  } finally {
    peers.kill();
    proxy.stop();
  }
}

// Each bound is so many stopped directions, each between 128 KiB under the
// 1 MiB floor and 256 KiB over it: a queue stops at the first read that
// takes it past the floor, and a drain may still shave it once it has. With
// the reading left on, the same scenes queued the 24 MiB whole.
describe("forward proxy queues", () => {
  test("one tunnel flooded both ways holds each queue at the floor", async () => {
    const seen = await flood(1, "client");
    expect(seen.oneWay).toBeGreaterThan(917_504);
    expect(seen.oneWay).toBeLessThanOrEqual(1_310_720);
    expect(seen.bothWays).toBeGreaterThan(1_835_008);
    expect(seen.bothWays).toBeLessThanOrEqual(2_621_440);
    expect(seen.firstStillHeld).toBeGreaterThan(917_504);
    expect(seen.firstStillHeld).toBeLessThanOrEqual(1_310_720);
    expect(seen.received).toEqual({
      clientReceived: [16_777_216],
      upstreamReceived: [25_165_824],
      outOfOrder: 0,
    });
    expect(seen.afterwards).toBe(0);
  }, 120_000);

  test("four tunnels flooded both ways hold each queue at the floor", async () => {
    const seen = await flood(4, "client");
    expect(seen.oneWay).toBeGreaterThan(3_670_016);
    expect(seen.oneWay).toBeLessThanOrEqual(5_242_880);
    expect(seen.bothWays).toBeGreaterThan(7_340_032);
    expect(seen.bothWays).toBeLessThanOrEqual(10_485_760);
    expect(seen.firstStillHeld).toBeGreaterThan(3_670_016);
    expect(seen.firstStillHeld).toBeLessThanOrEqual(5_242_880);
    expect(seen.received).toEqual({
      clientReceived: [16_777_216, 16_777_216, 16_777_216, 16_777_216],
      upstreamReceived: [25_165_824, 25_165_824, 25_165_824, 25_165_824],
      outOfOrder: 0,
    });
    expect(seen.afterwards).toBe(0);
  }, 120_000);

  test("an upstream that floods first is held at the floor the same way", async () => {
    const seen = await flood(1, "upstream");
    expect(seen.oneWay).toBeGreaterThan(917_504);
    expect(seen.oneWay).toBeLessThanOrEqual(1_310_720);
    expect(seen.bothWays).toBeGreaterThan(1_835_008);
    expect(seen.bothWays).toBeLessThanOrEqual(2_621_440);
    expect(seen.firstStillHeld).toBeGreaterThan(917_504);
    expect(seen.firstStillHeld).toBeLessThanOrEqual(1_310_720);
    expect(seen.received).toEqual({
      clientReceived: [25_165_824],
      upstreamReceived: [16_777_216],
      outOfOrder: 0,
    });
    expect(seen.afterwards).toBe(0);
  }, 120_000);

  // Four tunnels whose queues together may hold 2 MiB, half of what their
  // four floors would let them: each stops at the first read it cannot
  // write on once the queues together are past that, so each direction may
  // add a read's worth (up to 256 KiB) past it, or have a drain shave
  // 128 KiB off. Without the room the same scene holds 3.5 to 5 MiB one
  // way and 7 to 10 MiB both ways (the test above).
  test("four tunnels flooded both ways are held to the room all queues share, nothing is refused, and every byte arrives once it is read", async () => {
    const big = "r".repeat(4 * 1024 * 1024);
    const reading = Bun.serve({
      fetch: () => new Response(big),
      hostname: "127.0.0.1",
      port: 0,
    });
    let answered: { status: number; bytes: number } | undefined;
    try {
      const seen = await flood(4, "client", {
        room: 2 * 1024 * 1024,
        also: [{ host: "reading.test", port: reading.port ?? 0 }],
        // The room is full of bytes nobody reads. A request whose two ends
        // do read is still given its place and its whole answer.
        whileHeld: async (proxyPort) => {
          const response = await fetch(
            `http://reading.test:${reading.port}/answer`,
            { proxy: `http://127.0.0.1:${proxyPort}` },
          );
          answered = {
            status: response.status,
            bytes: (await response.arrayBuffer()).byteLength,
          };
        },
      });
      expect(answered).toEqual({ status: 200, bytes: 4_194_304 });
      expect(seen.oneWay).toBeGreaterThan(1_572_864);
      expect(seen.oneWay).toBeLessThanOrEqual(3_145_728);
      expect(seen.bothWays).toBeGreaterThan(1_572_864);
      expect(seen.bothWays).toBeLessThanOrEqual(4_194_304);
      expect(seen.firstStillHeld).toBeGreaterThan(1_572_864);
      expect(seen.firstStillHeld).toBeLessThanOrEqual(3_145_728);
      expect(seen.received).toEqual({
        clientReceived: [16_777_216, 16_777_216, 16_777_216, 16_777_216],
        upstreamReceived: [25_165_824, 25_165_824, 25_165_824, 25_165_824],
        outOfOrder: 0,
      });
      expect(seen.afterwards).toBe(0);
    } finally {
      await reading.stop(true);
    }
  }, 120_000);
});
