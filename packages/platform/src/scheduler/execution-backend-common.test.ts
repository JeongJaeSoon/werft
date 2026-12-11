import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  isolationVerdictOf,
  LOG_TAIL_READ_BYTES,
  readLogTail,
  staleOf,
  withoutSecrets,
  workerEnvironmentTail,
} from "./execution-backend-common.ts";

test("only a stamp made for this contract with other settings reads as settings that moved; no stamp, or any other, as an older contract", () => {
  const current = `7:${randomBytes(8).toString("hex")}`;
  const other = randomBytes(8).toString("hex");
  const verdicts = [
    undefined,
    "x:ab",
    `6:${other}`,
    "7",
    `7:${other.slice(1)}`,
    `07:${other}`,
    `7:${other}`,
    current,
    `8:${other}`,
  ].map((stamp) => isolationVerdictOf(stamp, 7, current));
  expect(verdicts).toEqual([
    "stale",
    "stale",
    "stale",
    "stale",
    "stale",
    "stale",
    "settings",
    "current",
    "newer",
  ]);
  expect(
    (["current", "settings", "stale"] as const).map((v) => staleOf(v)),
  ).toEqual([{}, { settingsOnly: true, stale: true }, { stale: true }]);
});

const bytes = (text: string) => new TextEncoder().encode(text);

// A worker's clients, in a process of their own: Bun reads the proxy
// variables once, at startup. A name only the proxy can look up, by plain
// http and by https, then a host NO_PROXY exempts, as the credential routes
// are. The https answers differ between Bun versions, so they are not printed.
const CLIENTS = `
const http = require("node:http");
const https = require("node:https");
const viaNode = (module, url) =>
  new Promise((resolve) => {
    const request = module.request(url, { timeout: 5000 }, (response) => {
      let text = "";
      response.on("data", (chunk) => (text += chunk));
      response.on("end", () => resolve(response.statusCode + " " + text));
    });
    request.on("timeout", () => request.destroy(new Error("timed out")));
    request.on("error", (error) => resolve("error " + (error.code ?? error.message)));
    request.end();
  });
const viaFetch = (url) =>
  fetch(url, { signal: AbortSignal.timeout(5000) }).then(
    async (response) => response.status + " " + (await response.text()),
    (error) => "error " + (error.code ?? error.message),
  );
const direct = process.argv[1];
console.log("node:http " + (await viaNode(http, "http://only-the-proxy.test/node-http")));
console.log("fetch " + (await viaFetch("http://only-the-proxy.test/fetch")));
await viaNode(https, "https://only-the-proxy.test/node-https");
await viaFetch("https://only-the-proxy.test/fetch-https");
console.log("node:http " + (await viaNode(http, direct + "/node-http")));
console.log("fetch " + (await viaFetch(direct + "/fetch")));
`;

test("a Bun process with the proxy variables a worker is given sends node:http, node:https and fetch through the proxy, and an exempt host directly", async () => {
  const asked: string[] = [];
  // Answers a forwarded request, refuses a tunnel, and says what it was asked.
  const proxy = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(socket, chunk) {
        const line = new TextDecoder().decode(chunk).split("\r\n")[0] ?? "";
        asked.push(line);
        const tunnel = line.startsWith("CONNECT ");
        const body = tunnel ? "refused" : "through-proxy";
        socket.write(
          `HTTP/1.1 ${tunnel ? "502 Bad Gateway" : "200 OK"}\r\ncontent-length: ${body.length}\r\nconnection: close\r\n\r\n${body}`,
        );
        socket.end();
      },
    },
  });
  const direct = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("direct"),
  });
  try {
    const environment = Object.fromEntries(
      workerEnvironmentTail(
        {
          egressCredentialPort: direct.port ?? 0,
          egressProxyUrl: `http://127.0.0.1:${proxy.port}`,
          gatewayUrl: "http://gateway.test:3000",
          homeDir: "/home/worker",
          objectStore: { bucket: "sessions", region: "ap-northeast-1" },
          stopTimeoutSeconds: 3,
        },
        {
          executionId: crypto.randomUUID(),
          generation: 1,
          sessionId: crypto.randomUUID(),
        },
      ),
    );
    const client = Bun.spawn(
      [process.execPath, "-e", CLIENTS, `http://127.0.0.1:${direct.port}`],
      {
        env: { PATH: process.env.PATH ?? "", ...environment },
        stderr: "pipe",
        stdout: "pipe",
      },
    );
    const [out, err, code] = await Promise.all([
      new Response(client.stdout).text(),
      new Response(client.stderr).text(),
      client.exited,
    ]);
    expect({ code, err }).toEqual({ code: 0, err: "" });
    expect(out.trim().split("\n")).toEqual([
      "node:http 200 through-proxy",
      "fetch 200 through-proxy",
      "node:http 200 direct",
      "fetch 200 direct",
    ]);
    expect(asked).toEqual([
      "GET http://only-the-proxy.test/node-http HTTP/1.1",
      "GET http://only-the-proxy.test/fetch HTTP/1.1",
      "CONNECT only-the-proxy.test:443 HTTP/1.1",
      "CONNECT only-the-proxy.test:443 HTTP/1.1",
    ]);
  } finally {
    proxy.stop(true);
    await direct.stop(true);
  }
}, 30_000);

test("an empty log is no tail at all", async () => {
  expect(
    await readLogTail(async () => ({ cut: false, output: bytes("") })),
  ).toBeUndefined();
});

test("a read that hit the cut is asked again for fewer lines, and the last cut one keeps its start", async () => {
  const asked: number[] = [];
  const long = "x".repeat(LOG_TAIL_READ_BYTES);
  const tail = await readLogTail(async (lines) => {
    asked.push(lines);
    return { cut: true, output: bytes(long) };
  });
  expect(asked).toEqual([200, 20, 1]);
  expect(tail?.startsWith("xxx")).toBe(true);
  expect(tail?.endsWith("its end was not read]\n")).toBe(true);
});

test("a secret that appears twice in an error message is redacted both times", () => {
  const error = withoutSecrets(
    new Error("start fake-nonce-1 failed; retry with fake-nonce-1 refused"),
    ["fake-nonce-1"],
  );
  expect((error as Error).message).toBe(
    "start [redacted] failed; retry with [redacted] refused",
  );
});
