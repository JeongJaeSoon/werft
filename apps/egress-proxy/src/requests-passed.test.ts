import { afterEach, describe, expect, test } from "bun:test";
import { connect, createServer, type Socket } from "node:net";
import { mint } from "@werft-ai/system/wire-values";
import { startFakeEgressAuthorizer } from "@werft-ai/testkit/fakes/egress-authorizer";
import { startFakePackageRegistry } from "@werft-ai/testkit/fakes/package-registry";
import { createWaitRoom } from "./admission.ts";
import { startCredentialProxy } from "./credential.ts";
import { createRefusalJournal } from "./environment-witness.ts";
import type { ForwardAllow } from "./forward-allow.ts";
import type { PackageInstall } from "./package-security/package-install-report.ts";
import { startEgressProxy } from "./proxy.ts";
import type { EgressProxyOptions } from "./proxy-options.ts";

const quiet = () => {};
const logger = { debug: quiet, error: quiet, info: quiet, warn: quiet };
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const CLIENT = "127.0.0.1";
/** A journal that was there for longer than any test asks about. */
function journal() {
  let started = true;
  const refusals = createRefusalJournal(() =>
    started ? -60_000 : performance.now(),
  );
  started = false;
  const of = () => refusals.of(CLIENT, 30_000, 0);
  return {
    refusals,
    of,
    clean: () => {
      const { complete, hosts, refused } = of();
      return complete && hosts.length === 0 && !refused;
    },
  };
}

/** Sends `text` and reads what comes back, gone after `leaveMs`. */
const said = (port: number, text: string, leaveMs?: number) =>
  new Promise<string>((done) => {
    let heard = "";
    const socket = connect(port, CLIENT, () => {
      socket.write(text);
      if (leaveMs !== undefined) setTimeout(() => socket.destroy(), leaveMs);
    });
    socket.on("data", (chunk) => {
      heard += chunk.toString("latin1");
    });
    socket.on("error", quiet);
    socket.on("close", () => done(heard));
  });

describe("the forward port", () => {
  const TUNNEL = `CONNECT files.example:443 HTTP/1.1\r\nhost: files.example:443\r\nproxy-authorization: Basic ${btoa(`${mint("egressTraceId")}:none`)}\r\n`;

  async function port(options: Partial<EgressProxyOptions>) {
    const noted = journal();
    const proxy = await startEgressProxy({
      hostname: CLIENT,
      port: 0,
      logger,
      policy: { allow: [], allowPrivate: [] },
      resolve: async () => ["93.184.216.34"],
      ...options,
      refusals: noted.refusals,
    });
    cleanups.push(() => proxy.stop());
    return { ...noted, at: proxy.port };
  }
  const answering = (
    kind: "deny" | "unanswered",
    afterMs: number,
  ): Partial<EgressProxyOptions> => ({
    forwardAllow: {
      ask: async () => {
        await Bun.sleep(afterMs);
        return { kind, reason: "told" };
      },
    } as unknown as ForwardAllow,
  });

  /** An upstream the lists open, that says `answer` to each request. */
  async function upstream(answer: (socket: Socket) => void) {
    const server = createServer((socket) => {
      socket.on("error", quiet);
      socket.once("data", () => answer(socket));
    });
    await new Promise<void>((done) => server.listen(0, CLIENT, done));
    cleanups.push(() => server.close());
    const { port: at } = server.address() as { port: number };
    const open = { host: "files.test", port: at };
    return {
      get: `GET http://files.test:${at}/a HTTP/1.1\r\nhost: files.test\r\n`,
      options: {
        policy: { allow: [], allowPrivate: [open] },
        resolve: async () => [CLIENT],
        selfAddresses: () => [],
      },
      control: { gateway: open },
    };
  }

  test("is clean after a request it passed whole", async () => {
    const { get, options } = await upstream((socket) =>
      socket.end("HTTP/1.1 200 OK\r\ncontent-length: 4\r\n\r\nfile"),
    );
    const { at, clean } = await port(options);
    expect(await said(at, `${get}\r\n`)).toEndWith("file");
    expect(clean()).toBe(true);
  });

  test("is not after one whose answer broke off, however it was framed", async () => {
    for (const framing of ["content-length: 9", "transfer-encoding: chunked"]) {
      const { get, options } = await upstream((socket) =>
        socket.end(`HTTP/1.1 200 OK\r\n${framing}\r\n\r\n4\r\nfi`),
      );
      const { at, clean } = await port(options);
      await said(at, `${get}\r\n`);
      expect([framing, clean()]).toEqual([framing, false]);
    }
  });

  test("is not while an answer is still on its way", async () => {
    const { get, options } = await upstream((socket) =>
      socket.write("HTTP/1.1 200 OK\r\ncontent-length: 9\r\n\r\nfi"),
    );
    const { at, clean } = await port(options);
    const left = said(at, `${get}\r\n`, 300);
    await Bun.sleep(150);
    expect(clean()).toBe(false);
    await left;
    expect(clean()).toBe(false);
  });

  test("names the address it refused", async () => {
    const { at, of } = await port(answering("deny", 0));
    expect(await said(at, `${TUNNEL}\r\n`)).toStartWith("HTTP/1.1 403");
    expect(of()).toMatchObject({ hosts: ["files.example"] });
  });

  test("is not clean after a client that left before its answer", async () => {
    for (const [kind, afterMs] of [
      ["deny", 300],
      ["unanswered", 0],
    ] as const) {
      const { at, clean } = await port(answering(kind, afterMs));
      expect(await said(at, `${TUNNEL}\r\n`, 100)).toBe("");
      await Bun.sleep(300);
      expect([kind, clean()]).toEqual([kind, false]);
    }
  });

  test("is not after one that left the line it stood in", async () => {
    const { at, clean } = await port({
      ...answering("deny", 400),
      maxConnectionsPerClient: 1,
    });
    const first = said(at, `${TUNNEL}\r\n`, 50);
    await Bun.sleep(20);
    await said(at, "CONNECT ", 50);
    await first;
    expect(clean()).toBe(false);
  });

  test("is not after one turned away with the line full, before it said anything", async () => {
    const { at, clean } = await port({
      ...answering("unanswered", 0),
      maxConnections: 1,
      waitRoom: createWaitRoom(1),
    });
    const before = clean();
    const silent = Array.from({ length: 4 }, () => said(at, "", 200));
    const heard = await Promise.all(silent);
    expect(heard.some((text) => text.startsWith("HTTP/1.1 503"))).toBe(true);
    expect([before, clean()]).toEqual([true, false]);
  });

  test("is not after a head it does not read, or that never ends", async () => {
    for (const [status, text] of [
      ["431", `${TUNNEL}x: ${"x".repeat(200_000)}\r\n\r\n`],
      ["408", TUNNEL],
      ["400", "GET /a HTTP/1.1\r\nhost: files.example\r\n\r\n"],
    ] as const) {
      const { at, clean } = await port({
        ...answering("deny", 0),
        headTimeoutMs: 100,
      });
      expect(await said(at, text)).toStartWith(`HTTP/1.1 ${status}`);
      expect([status, clean()]).toEqual([status, false]);
    }
  });

  test("is not after a second request sent behind the first", async () => {
    const { get, options } = await upstream((socket) =>
      socket.end("HTTP/1.1 200 OK\r\ncontent-length: 4\r\n\r\nfile"),
    );
    const { at, clean } = await port(options);
    await said(at, `${get}\r\n${get}\r\n`);
    expect(clean()).toBe(false);
  });

  test("leaves out the worker's own: its calls to the control API, and a health check", async () => {
    const { get, options, control } = await upstream((socket) =>
      socket.end("HTTP/1.1 200 OK\r\ncontent-length: 9\r\n\r\nfi"),
    );
    const { at, clean } = await port({ ...options, ...control });
    await said(at, `${get}\r\n`);
    await said(at, "GET /healthz HTTP/1.1\r\nhost: a\r\n\r\n");
    expect(clean()).toBe(true);
  });
});

describe("the packages route", () => {
  const MODULE = "/example.com/m/@v/v1.0.0";
  const ZIP = `/packages/go${MODULE}.zip`;

  /** The credential port before a registry that answers each zip so. */
  function port(zip: (request: Request) => Response) {
    const registry = startFakePackageRegistry({
      [`${MODULE}.zip`]: zip,
      [`${MODULE}.mod`]: {
        body: "module example.com/m",
        headers: { "last-modified": new Date(0).toUTCString() },
      },
    });
    cleanups.push(registry.stop);
    const authorizer = startFakeEgressAuthorizer(() =>
      Response.json({
        session_id: "session",
        attempt_id: "attempt",
        upstream: { url: `http://registry.test:${registry.port}`, headers: [] },
        min_release_age_days: 7,
      }),
    );
    cleanups.push(authorizer.stop);
    const noted = journal();
    const installs: PackageInstall[] = [];
    const own = mint("egressTraceId");
    const proxy = startCredentialProxy({
      hostname: CLIENT,
      port: 0,
      logger,
      policy: {
        allow: [],
        allowPrivate: [{ host: "registry.test", port: registry.port }],
      },
      resolve: async () => [CLIENT],
      authorizer: { url: authorizer.url, token: own },
      reportPackageInstall: (one) => installs.push(one),
      refusals: noted.refusals,
    });
    cleanups.push(() => proxy.stop());
    return {
      ...noted,
      installs,
      get: (headers: Record<string, string> = {}, more: RequestInit = {}) =>
        fetch(`http://${CLIENT}:${proxy.port}${ZIP}`, {
          headers: { authorization: `Bearer ${own}`, ...headers },
          ...more,
        }),
    };
  }

  /** A body that stops after its first bytes, for good or to break off. */
  const stopping = (then: "waits" | "breaks") => () => {
    let sent = false;
    return new Response(
      new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (!sent) {
            sent = true;
            controller.enqueue(new Uint8Array(5_000));
            return;
          }
          await Bun.sleep(then === "waits" ? 1_000 : 100);
          controller.error(new Error("gone"));
        },
      }),
    );
  };

  test("is clean after a file it gave whole, and tells the package", async () => {
    const { get, clean, installs } = port(() => new Response("file"));
    expect(await (await get()).text()).toBe("file");
    await Bun.sleep(20);
    expect(clean()).toBe(true);
    expect(installs).toMatchObject([
      { registry: "go", package: "example.com/m", version: "v1.0.0" },
    ]);
  });

  test("tells the package of a file given in parts", async () => {
    const { get, installs } = port(
      () =>
        new Response("file", {
          status: 206,
          headers: { "content-range": "bytes 0-3/4" },
        }),
    );
    const answer = await get({ range: "bytes=0-" });
    expect([answer.status, await answer.text()]).toEqual([206, "file"]);
    expect(installs).toMatchObject([{ package: "example.com/m" }]);
  });

  test.each([
    ["HEAD 200", "HEAD", () => new Response("file")],
    ["HEAD 404", "HEAD", () => new Response("no file", { status: 404 })],
    ["204", "GET", () => new Response(null, { status: 204 })],
    ["304", "GET", () => new Response(null, { status: 304 })],
  ])(
    "is clean after an answer that has no body: %s",
    async (_, method, zip) => {
      const { get, clean } = port(zip);
      const answer = await get({ "if-none-match": '"a"' }, { method });
      expect([answer.status, await answer.text()]).toEqual([zip().status, ""]);
      await Bun.sleep(20);
      expect(clean()).toBe(true);
    },
  );

  test("is not clean after a file the registry broke off", async () => {
    const { get, clean } = port(stopping("breaks"));
    const got = await get()
      .then((answer) => answer.bytes())
      .catch(() => null);
    expect(got).toBeNull();
    expect(clean()).toBe(false);
  });

  test("is not after a client that left with part of it", async () => {
    const { get, clean } = port(stopping("waits"));
    const left = new AbortController();
    const answer = await get({}, { signal: left.signal });
    expect(answer.status).toBe(200);
    left.abort();
    await answer.bytes().catch(quiet);
    await Bun.sleep(100);
    expect(clean()).toBe(false);
  });
});
