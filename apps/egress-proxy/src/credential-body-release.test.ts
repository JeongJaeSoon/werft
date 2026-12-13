import { afterEach, describe, expect, test } from "bun:test";
import { createServer, type Socket } from "node:net";
import {
  type CredentialProxyServer,
  startCredentialProxy,
} from "./credential.ts";
import { createProxyLogger } from "./logger.ts";

const MIB = 1024 * 1024;
const BODY_BYTES = 4 * MIB;
const CALLS = 4;
const ROUNDS = 3;

/** How the upstream ends a model call. */
type Ending =
  | { answers: 200 | 500 }
  // Takes the connection, reads nothing, and hangs up when told to.
  | { answers: null };

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

async function until(met: () => boolean): Promise<void> {
  for (let tries = 0; tries < 500 && !met(); tries++) await Bun.sleep(10);
  expect(met()).toBe(true);
}

/** What a full collection leaves in array buffers; given a `limit`, once it is under it or 5 s have passed. */
async function arrayBuffersAfterGc(limit?: number): Promise<number> {
  for (let tries = 0; ; tries++) {
    Bun.gc(true);
    const left = process.memoryUsage().arrayBuffers;
    if (limit === undefined || left < limit || tries === 50) return left;
    await Bun.sleep(100);
  }
}

/** A credential proxy between a fake authorizer and an upstream that ends each call as `ending` says. */
function stand(ending: Ending) {
  const held: Socket[] = [];
  const answer = JSON.stringify({
    type: "message",
    model: "m",
    usage: { input_tokens: 1, output_tokens: 1 },
  });
  const upstream = createServer((socket) => {
    socket.on("error", () => {});
    if (ending.answers === null) {
      socket.pause();
      held.push(socket);
      return;
    }
    const status = ending.answers === 200 ? "200 OK" : "500 Server Error";
    let head = "";
    let left = -1;
    socket.on("data", (chunk: Buffer) => {
      if (left < 0) {
        head += chunk.toString("latin1");
        const end = head.indexOf("\r\n\r\n");
        if (end < 0) return;
        const length = /content-length: (\d+)/i.exec(head.slice(0, end));
        left = Number(length?.[1] ?? 0) - (head.length - (end + 4));
      } else {
        left -= chunk.byteLength;
      }
      if (left > 0) return;
      socket.end(
        `HTTP/1.1 ${status}\r\ncontent-type: application/json\r\ncontent-length: ${answer.length}\r\n\r\n${answer}`,
      );
    });
  });
  upstream.listen(0, "127.0.0.1");
  cleanups.push(() => {
    for (const socket of held) socket.destroy();
    upstream.close();
  });
  const upstreamPort = () => (upstream.address() as { port: number }).port;

  const authorizer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/exchanges") {
        return Response.json({ state: "open" }, { status: 201 });
      }
      if (path !== "/authorize") return Response.json({});
      return Response.json({
        session_id: "sess-1",
        attempt_id: "att-1",
        upstream: {
          url: `http://upstream.test:${upstreamPort()}`,
          headers: [["x-api-key", crypto.randomUUID()]],
        },
      });
    },
  });
  cleanups.push(() => authorizer.stop(true));

  let proxy: CredentialProxyServer | undefined;
  cleanups.push(() => proxy?.stop());
  const body = new Uint8Array(BODY_BYTES).fill(97);
  body.set(new TextEncoder().encode('{"model":"m","p":"'), 0);
  body.set(new TextEncoder().encode('"}'), BODY_BYTES - 2);
  const caller = crypto.randomUUID();

  return {
    /** One round: CALLS model calls at once, ended as `ending` says or by the caller hanging up. */
    async round(callerHangsUp = false): Promise<Array<number | "gone">> {
      await until(() => upstream.listening);
      proxy ??= startCredentialProxy({
        authorizer: {
          url: `http://127.0.0.1:${authorizer.port}`,
          token: crypto.randomUUID(),
        },
        hostname: "127.0.0.1",
        port: 0,
        logger: createProxyLogger("error", () => {}),
        policy: {
          allow: [],
          allowPrivate: [{ host: "upstream.test", port: upstreamPort() }],
        },
        resolve: async (host) =>
          host === "upstream.test" ? ["127.0.0.1"] : [],
      });
      const hangUp = new AbortController();
      const before = held.length;
      const answers = Array.from({ length: CALLS }, () =>
        fetch(`http://127.0.0.1:${proxy?.port}/provider/v1/messages`, {
          method: "POST",
          headers: { "x-api-key": caller, "content-type": "application/json" },
          body,
          signal: hangUp.signal,
        }).then(
          async (response) => {
            await response.arrayBuffer();
            return response.status;
          },
          () => "gone" as const,
        ),
      );
      if (ending.answers === null) {
        // Every call is at the upstream, its body read and being written.
        await until(() => held.length === before + CALLS);
        await Bun.sleep(50);
        if (callerHangsUp) hangUp.abort();
        else for (const socket of held.slice(before)) socket.destroy();
      }
      const statuses = await Promise.all(answers);
      for (const socket of held.slice(before)) socket.destroy();
      return statuses;
    },
  };
}

describe("a request body once its exchange has ended", () => {
  // Three rounds must leave less than one round's bodies behind: a body kept
  // per exchange would leave all three rounds'.
  const kept = async (round: () => Promise<Array<number | "gone">>) => {
    const before = await arrayBuffersAfterGc();
    const statuses: Array<number | "gone"> = [];
    for (let i = 0; i < ROUNDS; i++) statuses.push(...(await round()));
    const limit = before + CALLS * BODY_BYTES;
    return { statuses, grew: (await arrayBuffersAfterGc(limit)) - before };
  };
  const all = (status: number | "gone") =>
    Array<number | "gone">(ROUNDS * CALLS).fill(status);

  test("is let go when the upstream hung up before it answered", async () => {
    const proxy = stand({ answers: null });
    const { statuses, grew } = await kept(() => proxy.round());
    expect(statuses).toEqual(all(502));
    expect(grew).toBeLessThan(CALLS * BODY_BYTES);
  }, 30_000);

  test("is let go when the upstream answered 200", async () => {
    const proxy = stand({ answers: 200 });
    const { statuses, grew } = await kept(() => proxy.round());
    expect(statuses).toEqual(all(200));
    expect(grew).toBeLessThan(CALLS * BODY_BYTES);
  }, 30_000);

  test("is let go when the upstream answered 500", async () => {
    const proxy = stand({ answers: 500 });
    const { statuses, grew } = await kept(() => proxy.round());
    expect(statuses).toEqual(all(500));
    expect(grew).toBeLessThan(CALLS * BODY_BYTES);
  }, 30_000);

  test("is let go when the caller hung up while the upstream held it", async () => {
    const proxy = stand({ answers: null });
    const { statuses, grew } = await kept(() => proxy.round(true));
    expect(statuses).toEqual(all("gone"));
    expect(grew).toBeLessThan(CALLS * BODY_BYTES);
  }, 30_000);
});
