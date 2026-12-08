import { afterEach, describe, expect, test } from "bun:test";
import type { Socket } from "bun";
import { Link, SlowDownload } from "../scripts/seat-load/link.ts";

type Peer = { buffer: string };
type Request = { head: string; body: string; socket: Socket<Peer> };

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

/** A listener standing where the proxy does: it hands over each request. */
function listener(onRequest: (request: Request) => void) {
  const seen = { connections: 0, requests: [] as Request[] };
  const server = Bun.listen<Peer>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(socket) {
        seen.connections += 1;
        socket.data = { buffer: "" };
      },
      data(socket, chunk) {
        socket.data.buffer += chunk.toString("latin1");
        for (;;) {
          const end = socket.data.buffer.indexOf("\r\n\r\n");
          if (end < 0) return;
          const head = socket.data.buffer.slice(0, end);
          const length = Number(/content-length: (\d+)/i.exec(head)?.[1] ?? 0);
          const rest = socket.data.buffer.slice(end + 4);
          if (rest.length < length) return;
          socket.data.buffer = rest.slice(length);
          const request = { head, body: rest.slice(0, length), socket };
          seen.requests.push(request);
          onRequest(request);
        }
      },
    },
  });
  stops.push(() => server.stop(true));
  return { port: server.port, seen };
}

const answer = (socket: Socket<Peer>, body: string, more = "") =>
  socket.write(
    `HTTP/1.1 200 OK\r\ncontent-length: ${body.length}\r\n${more}\r\n${body}`,
  );
const settle = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe("Link", () => {
  test("three calls made at once go out one after another on one kept connection", async () => {
    let unanswered = 0;
    let unansweredMax = 0;
    const proxy = listener(({ socket, body }) => {
      unanswered += 1;
      unansweredMax = Math.max(unansweredMax, unanswered);
      setTimeout(() => {
        unanswered -= 1;
        answer(socket, body);
      }, 10);
    });
    let opened = 0;
    const link = new Link(proxy.port, "api.test:3200", () => {
      opened += 1;
    });
    stops.push(() => link.shut());
    const replies = await Promise.all(
      [1, 2, 3].map((n) =>
        link.post("/internal/worker/heartbeat", "token-1", { n }),
      ),
    );
    expect(replies).toEqual([
      { status: 200, body: '{"n":1}' },
      { status: 200, body: '{"n":2}' },
      { status: 200, body: '{"n":3}' },
    ]);
    expect(unansweredMax).toBe(1);
    expect(proxy.seen.connections).toBe(1);
    expect(opened).toBe(1);
    expect(proxy.seen.requests[0]?.head.split("\r\n")).toEqual([
      "POST http://api.test:3200/internal/worker/heartbeat HTTP/1.1",
      "Host: api.test:3200",
      "Connection: keep-alive",
      "Content-Type: application/json",
      "Authorization: Bearer token-1",
      "Content-Length: 7",
    ]);
  });

  test("a shut link fails the call in flight and never sends the two queued behind it", async () => {
    const proxy = listener(() => {});
    let opened = 0;
    const link = new Link(proxy.port, "api.test:3200", () => {
      opened += 1;
    });
    const calls = [1, 2, 3].map((n) =>
      link.post("/internal/worker/heartbeat", "token-1", { n }).then(
        () => "answered",
        (error: Error) => error.message,
      ),
    );
    while (proxy.seen.requests.length === 0) await settle(5);
    link.shut();
    expect(await Promise.all(calls)).toEqual([
      "link shut",
      "link shut",
      "link shut",
    ]);
    expect(link.connected).toBe(false);
    const after = await link
      .post("/internal/worker/heartbeat", "token-1", { n: 4 })
      .then(
        () => "answered",
        (error: Error) => error.message,
      );
    expect(after).toBe("link shut");
    await settle(50);
    expect(proxy.seen.requests.map((request) => request.body)).toEqual([
      '{"n":1}',
    ]);
    expect(proxy.seen.connections).toBe(1);
    expect(opened).toBe(1);
  });

  test("an answer that closes the connection: the next call opens another, and the first one's close does not fail it", async () => {
    const proxy = listener(({ socket, body }) => {
      if (body === '{"n":1}') {
        answer(socket, "one", "connection: close\r\n");
        return;
      }
      // Late enough for the first connection's close to reach the link
      // while this call waits.
      setTimeout(() => answer(socket, "two"), 100);
    });
    let opened = 0;
    const link = new Link(proxy.port, "api.test:3200", () => {
      opened += 1;
    });
    stops.push(() => link.shut());
    const first = await link.post("/internal/worker/next-input", "t", { n: 1 });
    const second = await link.post("/internal/worker/next-input", "t", {
      n: 2,
    });
    expect(first).toEqual({ status: 200, body: "one" });
    expect(second).toEqual({ status: 200, body: "two" });
    expect(opened).toBe(2);
    expect(proxy.seen.connections).toBe(2);
  });

  test("a get keeps the connection for the next", async () => {
    const proxy = listener(({ socket }) => answer(socket, "ok"));
    const link = new Link(proxy.port, "sink.test:8080");
    stops.push(() => link.shut());
    expect(await link.get("/idle")).toEqual({ status: 200, body: "ok" });
    expect(await link.get("/idle")).toEqual({ status: 200, body: "ok" });
    expect(link.connected).toBe(true);
    expect(proxy.seen.connections).toBe(1);
    expect(proxy.seen.requests[1]?.head.split("\r\n")).toEqual([
      "GET http://sink.test:8080/idle HTTP/1.1",
      "Host: sink.test:8080",
      "Connection: keep-alive",
    ]);
  });
});

describe("SlowDownload", () => {
  test("reads for 20 ms in every 400 and nothing between, while the sender goes on", async () => {
    // 16 KiB every 5 ms for as long as the connection is open.
    const piece = new Uint8Array(16 * 1024);
    let sent = 0;
    let sending: ReturnType<typeof setInterval> | undefined;
    const proxy = listener(({ socket }) => {
      socket.write("HTTP/1.1 200 OK\r\n\r\n");
      sending = setInterval(() => {
        sent += socket.write(piece);
      }, 5);
    });
    stops.push(() => clearInterval(sending));
    const download = new SlowDownload(proxy.port, "sink.test:8080", {
      everyMs: 400,
      forMs: 20,
    });
    stops.push(() => download.stop());
    await download.start("/stream");

    await settle(150);
    const read = download.received;
    const sentThen = sent;
    await settle(150);
    expect(download.status).toBe(200);
    expect(read).toBeGreaterThan(0);
    expect(download.received).toBe(read);
    expect(sent).toBeGreaterThan(sentThen);

    // The next 20 ms of reading, 400 ms after the first.
    await settle(200);
    expect(download.received).toBeGreaterThan(read);
    expect(download.connected).toBe(true);
    expect(download.cut).toBe(false);
    expect(proxy.seen.connections).toBe(1);
    expect(proxy.seen.requests[0]?.head.split("\r\n")).toEqual([
      "GET http://sink.test:8080/stream HTTP/1.1",
      "Host: sink.test:8080",
    ]);

    download.stop();
    expect(download.connected).toBe(false);
    expect(download.cut).toBe(false);
  });

  test("stopped while it connects, it asks for nothing", async () => {
    const proxy = listener(() => {});
    const download = new SlowDownload(proxy.port, "sink.test:8080", {
      everyMs: 400,
      forMs: 20,
    });
    const starting = download.start("/stream");
    download.stop();
    await starting;
    await settle(50);
    expect(download.connected).toBe(false);
    expect(proxy.seen.requests).toEqual([]);
  });

  test("a connection the proxy ends is marked cut, with the status it answered", async () => {
    const proxy = listener(({ socket }) => {
      socket.end(
        "HTTP/1.1 503 Service Unavailable\r\ncontent-length: 5\r\n\r\nbusy\n",
      );
    });
    const download = new SlowDownload(proxy.port, "sink.test:8080", {
      everyMs: 400,
      forMs: 20,
    });
    stops.push(() => download.stop());
    await download.start("/stream");
    while (download.connected) await settle(5);
    expect(download.status).toBe(503);
    expect(download.cut).toBe(true);
  });
});
