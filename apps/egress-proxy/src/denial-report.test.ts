import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mint } from "@werft-ai/system/wire-values";
import type { TCPSocketListener } from "bun";
import {
  createDenialReporter,
  createMcpServerRefusalReporter,
  createMcpToolListReporter,
  type EgressDenial,
  egressTraceIdOf,
} from "./denial-report.ts";
import type { ProxyLogger } from "./logger.ts";
import type { EgressResolver } from "./policy.ts";
import { type EgressProxyServer, startEgressProxy } from "./proxy.ts";

const TOKEN = mint("egressTraceId");
const basic = (user: string, password: string) =>
  `Basic ${btoa(`${user}:${password}`)}`;

function recordingLogger() {
  const lines: Array<[string, Record<string, unknown>]> = [];
  const log = (message: string, fields: Record<string, unknown> = {}) => {
    lines.push([message, fields]);
  };
  const logger: ProxyLogger = { debug: log, error: log, info: log, warn: log };
  return { lines, logger };
}

/** Sends one request head and reads until the proxy closes or answers. */
async function exchange(port: number, head: string): Promise<string> {
  let text = "";
  let done: () => void = () => {};
  const finished = new Promise<void>((resolve) => {
    done = resolve;
  });
  const socket = await Bun.connect({
    hostname: "127.0.0.1",
    port,
    socket: {
      data(_socket, chunk) {
        text += new TextDecoder().decode(chunk);
        if (text.includes("\r\n\r\n")) done();
      },
      close() {
        done();
      },
    },
  });
  socket.write(`${head}\r\n\r\n`);
  await Promise.race([finished, Bun.sleep(5_000)]);
  socket.end();
  return text;
}

// The upstreams of these tests listen on loopback, which a proxy holds as
// its own and refuses as a destination.
const noSelf = (): string[] => [];

describe("egressTraceIdOf", () => {
  test("reads the user name of Basic credentials whose password is none", () => {
    expect(egressTraceIdOf(basic(TOKEN, "none"))).toBe(TOKEN);
    expect(egressTraceIdOf(`basic  ${btoa(`${TOKEN}:none`)}`)).toBe(TOKEN);
  });

  test("a value that is not a prefix and 32 random bytes is no trace id", () => {
    const trace = mint("egressTraceId");
    for (const value of [
      trace.slice(0, -1),
      `${trace}a`,
      `${trace.slice(0, -1)}.`,
      `${trace.slice(0, -1)} `,
      `${trace}\n`,
      `a${trace}`,
      trace.slice("egress-trace-".length),
      "egress-trace-",
    ]) {
      expect(egressTraceIdOf(basic(value, "none"))).toBeUndefined();
    }
  });

  test("anything else is no trace id", () => {
    const trace = mint("egressTraceId");
    for (const field of [
      basic(trace, ""),
      basic(trace, "operator-password"),
      basic("operator", trace),
      basic("werft", trace),
      basic("operator", "none"),
      basic(`${trace}${"x".repeat(512)}`, "none"),
      undefined,
      "",
      `Bearer ${TOKEN}`,
      "Basic not*base64",
      `Basic ${btoa("no-colon")}`,
      basic("", "none"),
      basic("operator", "operator-password"),
      basic("%E0%A4%A", "none"),
      basic(trace, "%E0%A4%A"),
    ]) {
      expect(egressTraceIdOf(field)).toBeUndefined();
    }
  });
});

describe("the forward port reports what it refused", () => {
  let echo: TCPSocketListener<undefined>;
  let proxy: EgressProxyServer;
  let throwing: EgressProxyServer;
  const reported: EgressDenial[] = [];
  const resolve: EgressResolver = async (host) =>
    host === "private.test" ? ["10.0.0.7"] : ["127.0.0.1"];

  beforeAll(async () => {
    echo = Bun.listen<undefined>({
      hostname: "127.0.0.1",
      port: 0,
      socket: { data() {} },
    });
    const policy = {
      allow: [{ host: "private.test", port: 443 }],
      allowPrivate: [{ host: "open.test", port: echo.port }],
    };
    const silent = recordingLogger().logger;
    proxy = await startEgressProxy({
      selfAddresses: noSelf,
      logger: silent,
      policy,
      port: 0,
      resolve,
      reportDenial: (denial) => reported.push(denial),
    });
    throwing = await startEgressProxy({
      selfAddresses: noSelf,
      logger: silent,
      policy,
      port: 0,
      resolve,
      reportDenial: () => {
        throw new Error("reporter broke");
      },
    });
  });

  afterAll(() => {
    proxy.stop();
    throwing.stop();
    echo.stop(true);
  });

  test("a refused tunnel names its host and port, and is reported once with its token", async () => {
    reported.length = 0;
    const answer = await exchange(
      proxy.port,
      `CONNECT blocked.test:443 HTTP/1.1\r\nproxy-authorization: ${basic(TOKEN, "none")}`,
    );
    expect(answer).toStartWith("HTTP/1.1 403");
    expect(answer).toContain(
      "connect to blocked.test: the address is not on this agent's allowed list",
    );
    expect(reported).toEqual([
      { token: TOKEN, host: "blocked.test", port: 443 },
    ]);
  });

  test("a refused absolute-form request reports its host and port only", async () => {
    reported.length = 0;
    const answer = await exchange(
      proxy.port,
      `GET http://Blocked.test/private/path?key=hidden HTTP/1.1\r\nhost: blocked.test\r\nproxy-authorization: ${basic(TOKEN, "none")}`,
    );
    expect(answer).toStartWith("HTTP/1.1 403");
    expect(answer).toContain("connect to blocked.test:");
    expect(answer).not.toContain("private/path");
    expect(answer).not.toContain("hidden");
    expect(reported).toEqual([
      { token: TOKEN, host: "blocked.test", port: 80 },
    ]);
    expect(JSON.stringify(reported)).not.toContain("hidden");
  });

  test("a refusal without a token is answered the same and reported to nobody", async () => {
    reported.length = 0;
    for (const extra of ["", `\r\nproxy-authorization: Bearer ${TOKEN}`]) {
      const answer = await exchange(
        proxy.port,
        `CONNECT blocked.test:443 HTTP/1.1${extra}`,
      );
      expect(answer).toContain('"code":"address_not_allowed"');
    }
    expect(reported).toEqual([]);
  });

  test("two Proxy-Authorization fields are no one's token", async () => {
    reported.length = 0;
    await exchange(
      proxy.port,
      `CONNECT blocked.test:443 HTTP/1.1\r\nproxy-authorization: ${basic(TOKEN, "none")}\r\nproxy-authorization: ${basic("other", "none")}`,
    );
    expect(reported).toEqual([]);
  });

  test("an allowed tunnel is not reported", async () => {
    reported.length = 0;
    const answer = await exchange(
      proxy.port,
      `CONNECT open.test:${echo.port} HTTP/1.1\r\nproxy-authorization: ${basic(TOKEN, "none")}`,
    );
    expect(answer).toStartWith("HTTP/1.1 200");
    expect(reported).toEqual([]);
  });

  test("a refusal the allowlist does not decide is not reported", async () => {
    reported.length = 0;
    const answer = await exchange(
      proxy.port,
      `CONNECT private.test:443 HTTP/1.1\r\nproxy-authorization: ${basic(TOKEN, "none")}`,
    );
    expect(answer).toStartWith("HTTP/1.1 403");
    expect(answer).toContain('"code":"address_reserved"');
    expect(reported).toEqual([]);
  });

  test("a malformed tunnel authority is neither echoed nor reported", async () => {
    reported.length = 0;
    for (const [authority, raw] of [
      ["user:pw@blocked.test/p:443", "pw@"],
      ["abc:def:443", "abc:def"],
    ]) {
      const answer = await exchange(
        proxy.port,
        `CONNECT ${authority} HTTP/1.1\r\nproxy-authorization: ${basic(TOKEN, "none")}`,
      );
      expect(answer).toStartWith("HTTP/1.1 403");
      expect(answer).toContain('"code":"address_not_allowed"');
      expect(answer).not.toContain(raw);
    }
    const portZero = await exchange(
      proxy.port,
      `GET http://blocked.test:0/ HTTP/1.1\r\nhost: blocked.test\r\nproxy-authorization: ${basic(TOKEN, "none")}`,
    );
    expect(portZero).toStartWith("HTTP/1.1 403");
    expect(portZero).not.toContain("blocked.test:0");
    expect(reported).toEqual([]);
  });

  test("a name longer than DNS allows is refused and still reported, whole", async () => {
    reported.length = 0;
    const long = Array.from({ length: 6 }, () => "a".repeat(60)).join(".");
    expect(long.length).toBeGreaterThan(253);
    const token = mint("egressTraceId");
    const answer = await exchange(
      proxy.port,
      `CONNECT ${long}:443 HTTP/1.1\r\nproxy-authorization: ${basic(token, "none")}`,
    );
    expect(answer).toStartWith("HTTP/1.1 403");
    expect(reported).toEqual([{ token, host: long, port: 443 }]);
  });

  test("an IPv6 literal is named in brackets", async () => {
    reported.length = 0;
    const answer = await exchange(
      proxy.port,
      `CONNECT [2001:db8::1]:443 HTTP/1.1\r\nproxy-authorization: ${basic(TOKEN, "none")}`,
    );
    expect(answer).toContain("connect to [2001:db8::1]:");
    expect(reported).toEqual([
      { token: TOKEN, host: "2001:db8::1", port: 443 },
    ]);
  });

  test("a reporter that throws does not stop the refusal", async () => {
    const answer = await exchange(
      throwing.port,
      `CONNECT blocked.test:443 HTTP/1.1\r\nproxy-authorization: ${basic(TOKEN, "none")}`,
    );
    expect(answer).toStartWith("HTTP/1.1 403");
  });
});

describe("createMcpToolListReporter", () => {
  test("posts the list to the authorizer's tool list path; one an older API refuses is logged by its number of tools", async () => {
    const bearer = randomBytes(24).toString("hex");
    const received: unknown[] = [];
    let status = 200;
    const authorizer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        received.push([
          new URL(request.url).pathname,
          request.headers.get("authorization"),
          await request.json(),
        ]);
        return Response.json({}, { status });
      },
    });
    try {
      const { lines, logger } = recordingLogger();
      const report = createMcpToolListReporter({
        authorizerUrl: `http://127.0.0.1:${authorizer.port}/`,
        token: bearer,
        logger,
      });
      const list = {
        token: `wet_${randomBytes(24).toString("base64url")}`,
        server: "linear",
        account: "a1",
        tools: [{ name: "create_issue", readOnly: false }],
      };
      const until = Date.now() + 5_000;
      report(list);
      while (received.length === 0 && Date.now() < until) await Bun.sleep(10);
      expect(received).toEqual([["/mcp-tool-lists", `Bearer ${bearer}`, list]]);
      expect(lines).toEqual([]);
      status = 404;
      report(list);
      while (lines.length === 0 && Date.now() < until) await Bun.sleep(10);
      expect(lines).toMatchObject([[expect.any(String), { tools: 1 }]]);
      expect(JSON.stringify(lines)).not.toContain(list.token);
      expect(JSON.stringify(lines)).not.toContain("create_issue");
    } finally {
      authorizer.stop(true);
    }
  });
});

describe("createMcpServerRefusalReporter", () => {
  test("posts the refusal to the authorizer's MCP server refusal path with its bearer", async () => {
    const bearer = randomBytes(24).toString("hex");
    const egress = `wet_${randomBytes(24).toString("base64url")}`;
    const received: Array<{
      path: string;
      auth: string | null;
      body: unknown;
    }> = [];
    const authorizer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        received.push({
          path: new URL(request.url).pathname,
          auth: request.headers.get("authorization"),
          body: await request.json(),
        });
        return Response.json({ outcome: "recorded" });
      },
    });
    try {
      const { lines, logger } = recordingLogger();
      const report = createMcpServerRefusalReporter({
        authorizerUrl: `http://127.0.0.1:${authorizer.port}/`,
        token: bearer,
        logger,
      });
      const refusal = {
        token: egress,
        server: "linear",
        method: "tools/call",
        tool: "create_issue",
        status: 403,
      } as const;
      report(refusal);
      const until = Date.now() + 5_000;
      while (received.length === 0 && Date.now() < until) await Bun.sleep(10);
      expect(received).toEqual([
        {
          path: "/mcp-server-refusals",
          auth: `Bearer ${bearer}`,
          body: refusal,
        },
      ]);
      expect(lines).toEqual([]);
    } finally {
      authorizer.stop(true);
    }
  });

  test("a refused report, an older API's 404 among them, is dropped and logged without its token", async () => {
    const egress = `wet_${randomBytes(24).toString("base64url")}`;
    const authorizer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("Not found", { status: 404 }),
    });
    try {
      const { lines, logger } = recordingLogger();
      const report = createMcpServerRefusalReporter({
        authorizerUrl: `http://127.0.0.1:${authorizer.port}`,
        token: randomBytes(24).toString("hex"),
        logger,
      });
      report({
        token: egress,
        server: "linear",
        method: "tools/list",
        tool: null,
        status: 401,
      });
      const until = Date.now() + 5_000;
      while (lines.length === 0 && Date.now() < until) await Bun.sleep(10);
      expect(lines).toEqual([
        [
          "MCP server refusal report refused",
          {
            server: "linear",
            method: "tools/list",
            tool: null,
            status: 404,
          },
        ],
      ]);
      expect(JSON.stringify(lines)).not.toContain(egress);
    } finally {
      authorizer.stop(true);
    }
  });
});

describe("createDenialReporter", () => {
  test("posts the report to the authorizer's denial path with its bearer", async () => {
    const received: Array<{
      path: string;
      auth: string | null;
      body: unknown;
    }> = [];
    const authorizer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        received.push({
          path: new URL(request.url).pathname,
          auth: request.headers.get("authorization"),
          body: await request.json(),
        });
        return new Response(null, { status: 204 });
      },
    });
    try {
      const { lines, logger } = recordingLogger();
      const report = createDenialReporter({
        authorizerUrl: `http://127.0.0.1:${authorizer.port}/`,
        token: "service-bearer",
        logger,
      });
      report({ token: TOKEN, host: "blocked.test", port: 443 });
      const until = Date.now() + 5_000;
      while (received.length === 0 && Date.now() < until) await Bun.sleep(10);
      expect(received).toEqual([
        {
          path: "/egress-denials",
          auth: "Bearer service-bearer",
          body: { token: TOKEN, host: "blocked.test", port: 443 },
        },
      ]);
      expect(lines).toEqual([]);
    } finally {
      authorizer.stop(true);
    }
  });

  test("a report that fails or finds too many ahead is dropped, and the token is not logged", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const authorizer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch() {
        await held;
        return new Response("no", { status: 503 });
      },
    });
    try {
      const { lines, logger } = recordingLogger();
      const report = createDenialReporter({
        authorizerUrl: `http://127.0.0.1:${authorizer.port}`,
        token: "service-bearer",
        logger,
        maxInFlight: 1,
      });
      report({ token: TOKEN, host: "first.test", port: 443 });
      report({ token: TOKEN, host: "second.test", port: 443 });
      expect(lines).toEqual([
        [
          "Egress denial report dropped",
          { host: "second.test", port: 443, reason: "too many in flight" },
        ],
      ]);
      release();
      const until = Date.now() + 5_000;
      while (lines.length < 2 && Date.now() < until) await Bun.sleep(10);
      expect(lines[1]).toEqual([
        "Egress denial report refused",
        { host: "first.test", port: 443, status: 503 },
      ]);
      expect(JSON.stringify(lines)).not.toContain(TOKEN);
    } finally {
      authorizer.stop(true);
    }
  });
});
