import { afterEach, expect, test } from "bun:test";
import { connect } from "node:net";
import { join } from "node:path";
import { PermitRelay } from "./conversation/permit-relay.ts";
import { CredentialRelay } from "./credential-relay.ts";

const stops: Array<() => void> = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

const until = async (done: () => boolean) => {
  const end = Date.now() + 3_000;
  while (!done() && Date.now() < end) await Bun.sleep(5);
};

test("a relayed request that fails is one log line and an answer that may be asked for again", async () => {
  const asked = `asked-${crypto.randomUUID()}`;
  const child = Bun.spawn(
    [process.execPath, join(import.meta.dir, "testing/relay-failures.ts")],
    {
      env: { NODE_ENV: "production", ASKED: asked },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect(stderr).toBe("");
  expect(stdout).not.toContain(asked);
  const said = stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const failed = (
    relay: string,
    phase: string,
    kind = "TypeError",
    code: string = "ECONNRESET",
  ) =>
    expect.objectContaining({
      level: "warn",
      event: "worker.relay.failed",
      error: {
        kind,
        message: "The relayed request failed",
        source_code: code,
      },
      fields: { relay, phase, at: expect.stringMatching(/^[\w.-]+:\d+:\d+$/) },
    });
  // 503 where nothing was answered yet: no 4xx, which would end the retries.
  expect(said).toEqual([
    failed("credential", "in_answer"),
    { name: "package cut", answer: "cut" },
    failed("credential", "before_answer"),
    { name: "package at once", answer: 503 },
    failed("credential", "before_answer", "TypeError", "ERR_INVALID_URL"),
    { name: "no address", answer: 503 },
    failed("permit", "in_answer"),
    { name: "call cut", answer: "cut" },
    failed("permit", "before_answer"),
    { name: "call at once", answer: 503 },
  ]);
}, 30_000);

test("an answer waits upstream while its reader takes nothing, and is let go with no line once the reader leaves", async () => {
  const MIB = 1024 * 1024;
  const block = new Uint8Array(MIB);
  let sent = 0;
  let closed = false;
  const push = (socket: { write(data: Uint8Array): number }) => {
    for (let n = 1; n > 0 && sent < 256 * MIB; sent += n)
      n = Math.max(socket.write(block), 0);
  };
  const upstream = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(socket) {
        socket.write(`HTTP/1.1 200 OK\r\ncontent-length: ${256 * MIB}\r\n\r\n`);
        push(socket);
      },
      drain: push,
      close() {
        closed = true;
      },
    },
  });
  const lines: string[] = [];
  const relay = new CredentialRelay(
    `http://127.0.0.1:${upstream.port}`,
    (line) => lines.push(line),
  );
  stops.push(relay.stop, () => upstream.stop(true));
  const { port, host } = new URL(relay.packagesOriginFor("token"));
  const reader = connect(Number(port), "127.0.0.1");
  reader.write(`GET /packages/npm/large HTTP/1.1\r\nhost: ${host}\r\n\r\n`);
  await new Promise((resolve) => reader.once("data", resolve));
  reader.pause();
  await Bun.sleep(500);
  // What the sockets on the way hold, not what the relay would gather.
  expect(sent).toBeLessThan(64 * MIB);
  expect(closed).toBe(false);
  reader.destroy();
  await until(() => closed);
  expect(closed).toBe(true);
  await Bun.sleep(20);
  expect(lines).toEqual([]);
});

test("whoever leaves while its answer is waited for is no failure of either relay", async () => {
  let asked = 0;
  let closed = 0;
  const upstream = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(socket, chunk) {
        if (new TextDecoder().decode(chunk).includes("/begun"))
          socket.write("HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\npart");
        asked += 1;
      },
      close() {
        closed += 1;
      },
    },
  });
  const url = `http://127.0.0.1:${upstream.port}`;
  const lines: string[] = [];
  const warn = (line: string) => lines.push(line);
  const relay = new CredentialRelay(url, warn);
  const permits = new PermitRelay(url, { warn });
  stops.push(
    relay.stop,
    () => permits.stop(),
    () => upstream.stop(true),
  );
  const key = permits.open();
  permits.hold(key, "permit");
  const origin = `${relay.packagesOriginFor("token")}/packages`;
  for (const address of [origin, permits.url]) {
    for (const path of ["begun", "silent"]) {
      const before = asked;
      const leaving = new AbortController();
      const answer = fetch(`${address}/${path}`, {
        headers: { "x-api-key": key },
        signal: leaving.signal,
      })
        .then((response) => response.text())
        .catch(() => "left");
      await until(() => asked > before);
      await Bun.sleep(50);
      leaving.abort();
      expect(await answer).toBe("left");
    }
  }
  await until(() => closed === 4);
  expect(closed).toBe(4);
  await Bun.sleep(20);
  expect(lines).toEqual([]);
});
