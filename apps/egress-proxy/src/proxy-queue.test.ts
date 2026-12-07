import { describe, expect, test } from "bun:test";
import { clientHello } from "@werft-ai/testkit/tls-client-hello";
import { createProxyLogger } from "./logger.ts";
import { startEgressProxy } from "./proxy.ts";

/**
 * What the proxy holds for peers that are not reading, while both ends of a
 * tunnel send. A socket that is written to while its reading is stopped is
 * the case Bun gets wrong (see `stopped` in proxy.ts): the queue then took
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
  const proxy = await startEgressProxy({
    selfAddresses: () => [],
    logger: createProxyLogger("error", () => undefined),
    maxBufferedBytes: FLOOR,
    policy: {
      allow: [],
      allowPrivate: [{ host: "tunnel.test", port: upstreamPort }],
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
    const near = directions * (FLOOR - 128 * 1024);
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
    expect(await tell(`send ${second}`)).toBe("ok");
    const bothWays = await level(2 * tunnels);
    expect(await tell(`read ${first}`)).toBe("ok");
    const firstStillHeld = await level(tunnels);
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
});
