import { afterEach, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { Link, SlowDownload } from "../scripts/seat-load/link.ts";

// The sink and proxy processes of scripts/seat-load/fake-workers.ts as a run
// starts them, with a stub where the worker gateway listens: no database.
const SCRIPT = fileURLToPath(
  new URL("../scripts/seat-load/fake-workers.ts", import.meta.url),
);
const API_HOST = "api.werft-scale.invalid";
const SINK_HOST = "sink.werft-scale.invalid";

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

type Message = Record<string, unknown> & { type: string };
function role(name: string, flags: string[]) {
  const messages: Message[] = [];
  const child = Bun.spawn({
    cmd: [process.execPath, SCRIPT, "--role", name, ...flags],
    stdio: ["ignore", "inherit", "inherit"],
    ipc: (message: Message) => {
      messages.push(message);
    },
  });
  stops.push(() => child.kill());
  const said = async (type: string) => {
    const by = performance.now() + 30_000;
    for (;;) {
      const message = messages.find((m) => m.type === type);
      if (message) return message;
      if (performance.now() > by) throw new Error(`${name} sent no ${type}`);
      await Bun.sleep(20);
    }
  };
  return { said };
}

test("a kept connection, a slow download and a worker call go through the proxy process to the sink and the gateway, and the proxy says what it started with and what stood", async () => {
  const gateway = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) =>
      Response.json({
        path: new URL(request.url).pathname,
        token: request.headers.get("authorization"),
      }),
  });
  stops.push(() => gateway.stop(true));
  const sink = role("sink", []);
  const sinkPort = Number((await sink.said("listening")).port);
  const proxy = role("proxy", [
    ...["--api-port", String(gateway.port)],
    ...["--sink-port", String(sinkPort)],
    ...["--queue-room-mib", "1"],
  ]);
  const listening = await proxy.said("listening");
  const proxyPort = Number(listening.port);
  expect(listening.started).toEqual({
    max_connections: expect.any(Number),
    open_files: expect.any(Number),
    queue_room_bytes: 1_048_576,
  });

  const download = new SlowDownload(proxyPort, `${SINK_HOST}:${sinkPort}`, {
    everyMs: 300,
    forMs: 30,
  });
  stops.push(() => download.stop());
  await download.start("/stream");

  const kept = new Link(proxyPort, `${SINK_HOST}:${sinkPort}`);
  stops.push(() => kept.shut());
  expect(await kept.get("/idle")).toEqual({ status: 200, body: "ok" });
  expect(await kept.get("/idle")).toEqual({ status: 200, body: "ok" });
  expect(kept.connected).toBe(true);

  const worker = new Link(proxyPort, `${API_HOST}:${gateway.port}`);
  stops.push(() => worker.shut());
  const beat = await worker.post("/internal/worker/heartbeat", "token-1", {});
  expect(beat.status).toBe(200);
  expect(JSON.parse(beat.body)).toEqual({
    path: "/internal/worker/heartbeat",
    token: "Bearer token-1",
  });

  // The sink sends 16 KiB every 250 ms; two reads of 30 ms, 300 ms apart.
  await Bun.sleep(700);
  expect(download.status).toBe(200);
  expect(download.received).toBeGreaterThanOrEqual(16 * 1024);
  expect(download.cut).toBe(false);

  const sample = await proxy.said("sample");
  expect(sample.rssBytes).toBeGreaterThan(0);
  expect(sample.queuedBytes).toEqual(expect.any(Number));
  expect(sample.loopLag).toEqual(expect.any(Array));
  expect(sample.stood).toEqual({
    work: { connections: 0, longestMs: 0 },
    control: { connections: 0, longestMs: 0 },
  });

  // A destination the proxy was not given is refused, the sink's port too.
  const other = new Link(proxyPort, `other.werft-scale.invalid:${sinkPort}`);
  stops.push(() => other.shut());
  expect((await other.get("/idle")).status).toBe(403);
});
