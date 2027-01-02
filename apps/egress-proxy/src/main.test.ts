import { afterEach, expect, spyOn, test } from "bun:test";
import { gzipSync } from "node:zlib";
import { packToolVersions } from "@werft-ai/system/tools";
import { egressProxyConfigFromEnv } from "./config.ts";
import * as forwardAllowModule from "./forward-allow.ts";
import { createProxyLogger } from "./logger.ts";
import { drainCapOf, listenerOptions, main, sizedFromMemory } from "./main.ts";
import { connectionsWithin, RSS_PER_TUNNEL_KIB } from "./open-files.ts";
import { startEgressProxy } from "./proxy.ts";

const AUTHORIZER_TOKEN = "authorizer-token-for-the-main-test-000000";
const WORKER_TOKEN = "worker-attempt-token";

/** What the proxy asks for as it starts; 204 where the API has none yet. */
const LISTS = ["/package-advisories", "/tool-versions", "/fetched-files"];

const cleanups: Array<() => void> = [];
// Newest first, and waited for: a reporter's last word goes to its own
// authorizer before that closes, never to the next test's on the same port.
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function freePort(): number {
  const listener = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: { data() {} },
  });
  const { port } = listener;
  listener.stop(true);
  return port;
}

// Older releases' compose defaults put the provider, the git host and
// LocalStack on the credential lists. Left set, they open nothing: a grant
// with no mark is refused by the route.
test("an upstream on credential lists left set is refused by its route without a mark and by the forward proxy", async () => {
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => Response.json({ id: "msg_1" }),
  });
  cleanups.push(() => upstream.stop(true));
  const upstreamUrl = `http://127.0.0.1:${upstream.port}`;
  const authorizer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.headers.get("authorization") !== `Bearer ${AUTHORIZER_TOKEN}`)
        return new Response("no", { status: 401 });
      if (LISTS.includes(new URL(request.url).pathname))
        return new Response(null, { status: 204 });
      // A billed call waits for the exchange ledger to open it.
      if (new URL(request.url).pathname === "/exchanges")
        return Response.json({ state: "open" }, { status: 201 });
      // The proxy's own log lines: one JSON object a line, not one body.
      if (new URL(request.url).pathname === "/egress-logs")
        return new Response(null, { status: 204 });
      const body = (await request.json()) as { token: string };
      if (body.token !== WORKER_TOKEN)
        return new Response("unknown", { status: 401 });
      return Response.json({
        session_id: "sess-1",
        attempt_id: "att-1",
        upstream: { url: upstreamUrl, headers: [["x-api-key", "sk-kept"]] },
      });
    },
  });
  cleanups.push(() => authorizer.stop(true));

  const forwardPort = freePort();
  const credentialPort = freePort();
  const server = await main({
    // The gateway's place on the forward list; nothing listens there.
    WORKER_GATEWAY_URL: `http://127.0.0.1:${freePort()}`,
    EGRESS_CREDENTIAL_ALLOWLIST: `127.0.0.1:${upstream.port}`,
    EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST: `127.0.0.1:${upstream.port}`,
    EGRESS_AUTHORIZER_URL: `http://127.0.0.1:${authorizer.port}`,
    EGRESS_AUTHORIZER_TOKEN: AUTHORIZER_TOKEN,
    EGRESS_CREDENTIAL_PORT: String(credentialPort),
    EGRESS_PROXY_HOST: "127.0.0.1",
    EGRESS_PROXY_PORT: String(forwardPort),
    LOG_LEVEL: "warn",
  });
  cleanups.push(() => server.stop());

  const forwarded = await fetch(`${upstreamUrl}/v1/messages`, {
    method: "POST",
    body: "{}",
    proxy: `http://127.0.0.1:${forwardPort}`,
  });
  expect(forwarded.status).toBe(403);
  expect(await forwarded.text()).toContain('"code":"address_not_allowed"');

  const routed = await fetch(
    `http://127.0.0.1:${credentialPort}/provider/v1/messages`,
    {
      method: "POST",
      headers: { "x-api-key": WORKER_TOKEN },
      body: "{}",
    },
  );
  expect(routed.status).toBe(403);
});

// Workers send spans to the API's trace ingest through the forward proxy.
// As the installation's own address no workspace row can open it.
test("the trace ingest's host and port open without asking, a set TRACE_INGEST_URL's alone: another port on its host stays shut, and unset it opens nothing", async () => {
  const listen = () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("spans taken"),
    });
    cleanups.push(() => server.stop(true));
    return `http://127.0.0.1:${server.port}`;
  };
  const ingest = listen();
  const besideIngest = listen();
  const statusThrough = async (environment: Record<string, string>) => {
    const config = egressProxyConfigFromEnv({
      WORKER_GATEWAY_URL: `http://127.0.0.1:${freePort()}`,
      EGRESS_PROXY_HOST: "127.0.0.1",
      EGRESS_PROXY_PORT: String(freePort()),
      ...environment,
    });
    const { forward } = listenerOptions(config, {
      logger: createProxyLogger("error"),
      connections: connectionsWithin(1024, null),
      queueRoomMib: 64,
      rooms: { stored: 1, called: 1, other: 1 },
    });
    // The upstreams listen on loopback, which is this proxy's own otherwise.
    const server = await startEgressProxy({
      ...forward,
      selfAddresses: () => [],
    });
    cleanups.push(() => server.stop());
    const forwardPort = server.port;
    const status = async (url: string) =>
      (
        await fetch(`${url}/v1/traces`, {
          method: "POST",
          body: "{}",
          proxy: `http://127.0.0.1:${forwardPort}`,
        })
      ).status;
    return { ingest: await status(ingest), beside: await status(besideIngest) };
  };

  expect(await statusThrough({ TRACE_INGEST_URL: ingest })).toEqual({
    ingest: 200,
    beside: 403,
  });
  expect(await statusThrough({})).toEqual({ ingest: 403, beside: 403 });
});

test("stopped, the proxy says so to the authorizer while it still answers, and until then says its own addresses when asked", async () => {
  const forwardPort = freePort();
  const credentialPort = freePort();
  const said: { stopped?: true; answering: boolean }[] = [];
  const authorizer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname !== "/component-addresses")
        return new Response("unknown", { status: 401 });
      const body = (await request.json()) as { stopped?: true };
      // Is the credential listener still there as this report lands?
      const answering = await fetch(
        `http://127.0.0.1:${credentialPort}/healthz`,
      ).then(
        (response) => response.ok,
        () => false,
      );
      said.push({
        ...(body.stopped === true ? { stopped: true as const } : {}),
        answering,
      });
      return new Response(null, { status: 204 });
    },
  });
  cleanups.push(() => authorizer.stop(true));
  const server = await main({
    // The gateway's place on the forward list; nothing listens there.
    WORKER_GATEWAY_URL: `http://127.0.0.1:${freePort()}`,
    EGRESS_AUTHORIZER_URL: `http://127.0.0.1:${authorizer.port}`,
    EGRESS_AUTHORIZER_TOKEN: AUTHORIZER_TOKEN,
    EGRESS_CREDENTIAL_PORT: String(credentialPort),
    EGRESS_PROXY_HOST: "127.0.0.1",
    EGRESS_PROXY_PORT: String(forwardPort),
    LOG_LEVEL: "error",
  });
  cleanups.push(() => server.stop());
  const deadline = Date.now() + 3_000;
  while (said.length === 0) {
    if (Date.now() > deadline) throw new Error("no report in 3s");
    await Bun.sleep(5);
  }

  const own = await fetch(`http://127.0.0.1:${credentialPort}/own-addresses`, {
    headers: { authorization: `Bearer ${AUTHORIZER_TOKEN}` },
  });
  expect(own.status).toBe(200);
  expect(((await own.json()) as { addresses: string[] }).addresses).toContain(
    "127.0.0.1",
  );

  await server.stop();
  expect(said.at(-1)).toEqual({ stopped: true, answering: true });
  expect(said.filter((one) => one.stopped === true)).toHaveLength(1);
  await expect(
    fetch(`http://127.0.0.1:${credentialPort}/healthz`),
  ).rejects.toThrow();
});

// The API lists no installation host while one proxy its name answers with has
// no running report or does not say its addresses, and holds every new model
// call until it can.
test("a proxy waiting for its calls still says its addresses, and says it stopped only once they ended", async () => {
  const credentialPort = freePort();
  const said: boolean[] = [];
  const asked = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  const authorizer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/component-addresses") {
        const body = (await request.json()) as { stopped?: true };
        said.push(body.stopped === true);
        return new Response(null, { status: 204 });
      }
      if (LISTS.includes(new URL(request.url).pathname))
        return new Response(null, { status: 204 });
      asked.resolve();
      await answer.promise;
      return new Response("no", { status: 403 });
    },
  });
  cleanups.push(() => authorizer.stop(true));
  // Its rechecks are what cut an open tunnel after a revocation or a session
  // stop, so they go on for as long as the drain does.
  let rechecking = true;
  const make = forwardAllowModule.createForwardAllow;
  const spy = spyOn(
    forwardAllowModule,
    "createForwardAllow",
  ).mockImplementation((options) => {
    const made = make(options);
    return {
      ...made,
      stop() {
        rechecking = false;
        made.stop();
      },
    };
  });
  cleanups.push(() => spy.mockRestore());
  const server = await main({
    WORKER_GATEWAY_URL: `http://127.0.0.1:${freePort()}`,
    EGRESS_AUTHORIZER_URL: `http://127.0.0.1:${authorizer.port}`,
    EGRESS_AUTHORIZER_TOKEN: AUTHORIZER_TOKEN,
    EGRESS_CREDENTIAL_PORT: String(credentialPort),
    EGRESS_PROXY_HOST: "127.0.0.1",
    EGRESS_PROXY_PORT: String(freePort()),
    LOG_LEVEL: "error",
  });
  const deadline = Date.now() + 3_000;
  while (said.length === 0) {
    if (Date.now() > deadline) throw new Error("no report in 3s");
    await Bun.sleep(5);
  }
  const base = `http://127.0.0.1:${credentialPort}`;
  const call = () =>
    fetch(`${base}/provider/v1/messages`, {
      method: "POST",
      headers: { "x-api-key": AUTHORIZER_TOKEN },
      body: "{}",
    });
  const held = call().then((response) => response.status);
  await asked.promise;

  const stopping = Promise.resolve(server.stop());
  await Bun.sleep(100);
  const own = await fetch(`${base}/own-addresses`, {
    headers: { authorization: `Bearer ${AUTHORIZER_TOKEN}` },
  });
  expect(own.status).toBe(200);
  expect(said).not.toContain(true);
  expect(rechecking).toBe(true);
  const refused = await call();
  expect(refused.status).toBe(503);
  expect(refused.headers.get("connection")).toBe("close");

  answer.resolve();
  await stopping;
  expect(await held).not.toBe(503);
  expect(said.at(-1)).toBe(true);
  expect(rechecking).toBe(false);
});

// During an upgrade a new proxy runs beside the release before's API.
test.each([
  ["has no such path", () => new Response("no", { status: 404 })],
  ["answers it with something else", () => Response.json({ state: "open" })],
  ["fails on it", () => new Response("no", { status: 500 })],
  ["never answers it", () => new Promise<Response>(() => {})],
])(
  "the proxy works with an API that %s when asked for the tool versions and the downloaded files",
  async (_, answer) => {
    const asked = new Set<string>();
    const authorizer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const { pathname } = new URL(request.url);
        if (["/tool-versions", "/fetched-files"].includes(pathname)) {
          asked.add(pathname);
          return answer();
        }
        return pathname.endsWith("/messages") || request.method === "POST"
          ? new Response("no", { status: 401 })
          : new Response(null, { status: 204 });
      },
    });
    cleanups.push(() => authorizer.stop(true));
    const credentialPort = freePort();
    const server = await main({
      WORKER_GATEWAY_URL: `http://127.0.0.1:${freePort()}`,
      EGRESS_AUTHORIZER_URL: `http://127.0.0.1:${authorizer.port}`,
      EGRESS_AUTHORIZER_TOKEN: AUTHORIZER_TOKEN,
      EGRESS_CREDENTIAL_PORT: String(credentialPort),
      EGRESS_PROXY_HOST: "127.0.0.1",
      EGRESS_PROXY_PORT: String(freePort()),
      LOG_LEVEL: "error",
    });
    cleanups.push(() => server.stop());
    const deadline = Date.now() + 3_000;
    while (asked.size < 2) {
      if (Date.now() > deadline) throw new Error("not asked in 3s");
      await Bun.sleep(5);
    }
    await Bun.sleep(20);
    const base = `http://127.0.0.1:${credentialPort}`;
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
    // Judged by the API, as every call is.
    const call = await fetch(`${base}/provider/v1/messages`, {
      method: "POST",
      headers: { "x-api-key": WORKER_TOKEN },
      body: "{}",
    });
    expect(call.status).toBe(401);
  },
);

test("[보안] a tool's version with no checksum of its maker's is not had because its address is on the list of downloaded files", async () => {
  const made = new Date().toISOString();
  const at =
    "https://github.com/casey/just/releases/download/1.0.0/just-1.0.0.tar.gz";
  const lists: Record<string, Uint8Array> = {
    "/tool-versions": packToolVersions({
      generated_at: made,
      tools: {
        just: {
          "1.0.0": { at: "2026-01-01T00:00:00.000Z", tag: "1.0.0", files: {} },
        },
      },
    }),
    "/fetched-files": gzipSync(
      JSON.stringify({
        format: 1,
        generated_at: made,
        files: { [at]: { state: "listed", sha256: "0".repeat(64) } },
      }),
    ),
  };
  const given = new Set<string>();
  const authorizer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      const list = lists[pathname];
      if (list !== undefined) {
        given.add(pathname);
        return new Response(new Uint8Array(list));
      }
      return Response.json({
        session_id: "sess-1",
        attempt_id: "att-1",
        // Judged, and never connected to: the answer comes from the list.
        upstream: {
          url: "http://10.254.254.254",
          headers: [],
          allow: "private",
          deny: [],
        },
      });
    },
  });
  cleanups.push(() => authorizer.stop(true));
  const credentialPort = freePort();
  const server = await main({
    WORKER_GATEWAY_URL: `http://127.0.0.1:${freePort()}`,
    EGRESS_AUTHORIZER_URL: `http://127.0.0.1:${authorizer.port}`,
    EGRESS_AUTHORIZER_TOKEN: AUTHORIZER_TOKEN,
    EGRESS_CREDENTIAL_PORT: String(credentialPort),
    EGRESS_PROXY_HOST: "127.0.0.1",
    EGRESS_PROXY_PORT: String(freePort()),
    LOG_LEVEL: "error",
  });
  cleanups.push(() => server.stop());
  const deadline = Date.now() + 3_000;
  while (given.size < 2) {
    if (Date.now() > deadline) throw new Error("not asked in 3s");
    await Bun.sleep(5);
  }
  await Bun.sleep(50);
  const answer = await fetch(
    `http://127.0.0.1:${credentialPort}/packages/tools-github/just/1.0.0/linux-x64`,
    { headers: { authorization: `Bearer ${WORKER_TOKEN}` } },
  );
  expect(await answer.json()).toEqual({ because: "no_checksum" });
});

test("--drain-seconds sets how long a stop waits, and takes no other value", () => {
  expect(drainCapOf([])).toBeUndefined();
  expect(drainCapOf(["--drain-seconds", "3"])).toBe(3000);
  expect(drainCapOf(["--drain-seconds", "0"])).toBe(0);
  for (const refused of ["--drain-seconds=-1", "--drain-seconds=soon"]) {
    expect(() => drainCapOf([refused])).toThrow("number of seconds");
  }
});

test("the proxy's lines name it werft-egress-proxy, at the image's version", async () => {
  const authorizer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(null, { status: 204 }),
  });
  cleanups.push(() => authorizer.stop(true));
  const lines: string[] = [];
  const log = spyOn(console, "log").mockImplementation((line: string) => {
    lines.push(line);
  });
  try {
    const server = await main({
      WORKER_GATEWAY_URL: `https://127.0.0.1:${freePort()}`,
      EGRESS_AUTHORIZER_URL: `http://127.0.0.1:${authorizer.port}`,
      EGRESS_AUTHORIZER_TOKEN: AUTHORIZER_TOKEN,
      EGRESS_CREDENTIAL_PORT: String(freePort()),
      EGRESS_PROXY_HOST: "127.0.0.1",
      EGRESS_PROXY_PORT: String(freePort()),
      LOG_LEVEL: "warn",
      WERFT_VERSION: "v7.7.7",
    });
    cleanups.push(() => server.stop());
  } finally {
    log.mockRestore();
  }

  const warned = lines
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .find((record) =>
      String(record.message).startsWith("The worker gateway is https"),
    );
  expect(warned).toMatchObject({
    service: "werft-egress-proxy",
    version: "v7.7.7",
  });
});

test("the forward proxy and the credential routes count their waiting connections in one room, as large as the connections: a quarter of the open files, or what the memory holds", () => {
  const config = egressProxyConfigFromEnv({
    WORKER_GATEWAY_URL: "http://127.0.0.1:1",
    EGRESS_AUTHORIZER_URL: "http://127.0.0.1:2",
    EGRESS_AUTHORIZER_TOKEN: AUTHORIZER_TOKEN,
  });
  const reportModelCall = () => {};
  const optionsWith = (connections: ReturnType<typeof connectionsWithin>) =>
    listenerOptions(config, {
      logger: createProxyLogger("error"),
      connections,
      queueRoomMib: 64,
      rooms: { stored: 1, called: 1, other: 1 },
      reportModelCall,
    });
  const byFiles = optionsWith(connectionsWithin(1024, null));
  expect(byFiles.credential?.reportModelCall).toBe(reportModelCall);
  expect(byFiles.forward.waitRoom?.size).toBe(256);
  expect(byFiles.forward.maxConnections).toBe(256);
  expect(byFiles.forward.connectionsFrom).toBe("open_files");
  expect(byFiles.forward.connectionRoomBytes).toBeUndefined();
  expect(byFiles.credential?.waitRoom).toBe(byFiles.forward.waitRoom);
  const roomBytes = 245 * MIB;
  const byMemory = optionsWith(connectionsWithin(1_048_576, roomBytes));
  const tunnels = Math.floor(roomBytes / (RSS_PER_TUNNEL_KIB * 1024));
  expect(byMemory.forward.waitRoom?.size).toBe(tunnels);
  expect(byMemory.forward.maxConnections).toBe(tunnels);
  expect(byMemory.forward.connectionsFrom).toBe("memory");
  expect(byMemory.forward.connectionRoomBytes).toBe(roomBytes);
  expect(byMemory.credential?.waitRoom).toBe(byMemory.forward.waitRoom);
});

// 5120 MiB less Bun and the response queues (320) and the headroom (512):
// 4288. With credential routes the default rooms' 1152 MiB at 2.02 leave
// 1960.96, an eighth of it 245 MiB; without them an eighth of 4288 is 536.
// Each connection takes a tunnel's RSS_PER_TUNNEL_KIB of those bytes.
const OPEN_FILES = 1_048_576;
const MIB = 1024 * 1024;
const tunnelsIn = (mib: number) =>
  Math.floor((mib * 1024) / RSS_PER_TUNNEL_KIB);

test("with credential routes, 5120 MiB of memory gives the connections 245 MiB, a tunnel's bytes each, fewer than the open files allow", () => {
  const sized = sizedFromMemory(
    5120,
    OPEN_FILES,
    {},
    createProxyLogger("error"),
  );
  expect(sized.connections).toEqual({
    count: tunnelsIn(245),
    from: "memory",
    roomBytes: 245 * MIB,
  });
  expect(sized.rooms).toEqual({ stored: 512, called: 512, other: 128 });
  expect(sized.queueRoomMib).toBe(932);
});

test("without credential routes, 5120 MiB of memory gives the connections 536 MiB and a 2039 MiB queue room", () => {
  const sized = sizedFromMemory(
    5120,
    OPEN_FILES,
    null,
    createProxyLogger("error"),
  );
  expect(sized.connections).toEqual({
    count: tunnelsIn(536),
    from: "memory",
    roomBytes: 536 * MIB,
  });
  expect(sized.rooms).toBeNull();
  expect(sized.queueRoomMib).toBe(2039);
});

test("the forward proxy's start line says the memory set its connections", async () => {
  const lines: string[] = [];
  const logger = createProxyLogger("info", (line) => lines.push(line));
  const config = egressProxyConfigFromEnv({
    WORKER_GATEWAY_URL: "http://127.0.0.1:1",
    EGRESS_PROXY_HOST: "127.0.0.1",
    EGRESS_PROXY_PORT: String(freePort()),
  });
  const { rooms, connections, queueRoomMib } = sizedFromMemory(
    5120,
    OPEN_FILES,
    null,
    logger,
  );
  const proxy = await startEgressProxy(
    listenerOptions(config, { logger, connections, queueRoomMib, rooms })
      .forward,
  );
  cleanups.push(() => proxy.stop());
  const listening = lines
    .map((line) => JSON.parse(line))
    .find((record) => record.message === "Egress proxy listening");
  expect(listening?.fields).toMatchObject({
    max_connections: tunnelsIn(536),
    connections_from: "memory",
    connection_room_bytes: 536 * MIB,
  });
});
