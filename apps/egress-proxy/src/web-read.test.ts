import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { startLocalSite } from "@werft-ai/testkit/fakes/local-site";
import { startCredentialProxy } from "./credential.ts";
import { createProxyLogger } from "./logger.ts";
import {
  MAX_WEB_READ_BYTES,
  WEB_READ_STATUS_HEADER,
  webReadAnswer,
} from "./web-read.ts";

const value = () => randomBytes(32).toString("base64url");
const AUTHORIZER = value();
const READ = value();
const ATTEMPT = value();
const PUBLIC = "93.184.215.14";

const servers: Array<{ stop(force?: boolean): void }> = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

function serve(handle: (request: Request) => Response | Promise<Response>) {
  const server = startLocalSite(handle);
  servers.push(server);
  return server.port;
}

/**
 * The proxy with an authorizer that knows one read's token, good once, and an
 * attempt's own, which it grants every other route.
 */
function reading(
  upstream: Record<string, unknown>,
  options: Partial<Parameters<typeof startCredentialProxy>[0]> & {
    upstreamPort?: number;
    grant?: Record<string, unknown>;
  } = {},
) {
  const { upstreamPort = 1, grant = {}, ...rest } = options;
  const lines: string[] = [];
  let spent = false;
  const port = serve(async (request) => {
    const body = (await request.json()) as { token: string; purpose: string };
    const attempts = body.token === ATTEMPT && body.purpose !== "web_read";
    const reads = body.token === READ && body.purpose === "web_read" && !spent;
    if (!attempts && !reads) return new Response("no", { status: 401 });
    if (reads) spent = true;
    return Response.json({
      billing_ref: "read-1",
      log_fields: { session_id: "s", attempt_id: "a" },
      purpose: "web_read",
      upstream: { headers: [["accept", "text/html"]], ...upstream },
      ...grant,
    });
  });
  const proxy = startCredentialProxy({
    authorizer: { url: `http://127.0.0.1:${port}`, token: AUTHORIZER },
    hostname: "127.0.0.1",
    logger: createProxyLogger("info", (line) => lines.push(line)),
    policy: {
      allow: [],
      allowPrivate: [{ host: "page.test", port: upstreamPort }],
    },
    port: 0,
    resolve: async (host) => (host === "page.test" ? ["127.0.0.1"] : []),
    selfAddresses: () => [],
    ...rest,
  });
  servers.push(proxy);
  return {
    lines,
    get: (path = "/web-read", token = READ, headers = {}) =>
      fetch(`http://127.0.0.1:${proxy.port}${path}`, {
        headers: { authorization: `Bearer ${token}`, ...headers },
        redirect: "manual",
      }),
  };
}

describe("the web read route", () => {
  test("reads the address its token stands for, once, with only what the grant sends", async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const upstreamPort = serve((request) => {
      seen.push({
        url: request.url,
        headers: Object.fromEntries(request.headers),
      });
      return new Response("<p>hello</p>", {
        headers: { "content-type": "text/html", "set-cookie": "a=b" },
      });
    });
    const { get, lines } = reading(
      {
        url: `http://page.test:${upstreamPort}/`,
        target: "/a%20page?q=1",
      },
      { upstreamPort },
    );
    const first = await get("/web-read", READ, { cookie: "mine=1" });
    expect(first.status).toBe(200);
    expect(first.headers.get(WEB_READ_STATUS_HEADER)).toBe("200");
    expect(first.headers.get("x-werft-web-read-type")).toBe("text/html");
    expect(first.headers.get("set-cookie")).toBeNull();
    expect(await first.text()).toBe("<p>hello</p>");
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toEndWith("/a%20page?q=1");
    expect(seen[0]?.headers).toMatchObject({ accept: "text/html" });
    expect(seen[0]?.headers.cookie).toBeUndefined();
    expect(seen[0]?.headers.authorization).toBeUndefined();
    const again = await get();
    expect([again.status, again.headers.get(WEB_READ_STATUS_HEADER)]).toEqual([
      401,
      null,
    ]);
    expect(seen).toHaveLength(1);
    expect(lines.join("\n")).not.toContain("a%20page");
  });

  test("a worker's own token reads nothing here, and a read's grant opens no other route", async () => {
    let reached = 0;
    const upstreamPort = serve(() => {
      reached += 1;
      return new Response("page");
    });
    const { get } = reading(
      { url: `http://page.test:${upstreamPort}/`, target: "/" },
      { upstreamPort },
    );
    expect((await get("/web-read", ATTEMPT)).status).toBe(401);
    expect((await get("/packages/npm/left-pad", ATTEMPT)).status).toBe(503);
    // A grant that names no route is an attempt's, for every route but this.
    const attempts = reading(
      { url: `http://page.test:${upstreamPort}/`, target: "/" },
      { upstreamPort, grant: { purpose: undefined } },
    );
    expect((await attempts.get()).status).toBe(503);
    expect(reached).toBe(0);
  });

  test("no address in the request, and no other method, is a route", async () => {
    const { get } = reading({ url: "http://page.test/", target: "/" });
    expect((await get("/web-read?url=https://a.test/")).status).toBe(404);
    expect((await get("/web-read/https://a.test/")).status).toBe(404);
  });

  test("hands a redirect back and does not follow it", async () => {
    let reached = 0;
    const upstreamPort = serve(() => {
      reached += 1;
      return new Response("moved", {
        status: 302,
        headers: { location: "http://169.254.169.254/latest" },
      });
    });
    const { get } = reading(
      { url: `http://page.test:${upstreamPort}/`, target: "/" },
      { upstreamPort },
    );
    const answer = await get();
    expect([
      answer.status,
      answer.headers.get(WEB_READ_STATUS_HEADER),
      answer.headers.get("x-werft-web-read-location"),
      answer.headers.get("location"),
      await answer.text(),
    ]).toEqual([200, "302", "http://169.254.169.254/latest", null, ""]);
    expect(reached).toBe(1);
  });

  test("a public name that answers with an inside address, or the installation's, is not dialled", async () => {
    for (const [answers, deny] of [
      [["10.0.0.4"], []],
      [["169.254.169.254"], []],
      [["127.0.0.1"], []],
      [[PUBLIC], [PUBLIC]],
      [[PUBLIC, "192.168.0.9"], []],
    ] as const) {
      const { get } = reading(
        {
          url: "https://page.test/",
          target: "/",
          allow: "public_https",
          deny: ["api", ...deny],
        },
        { resolve: async () => [...answers] },
      );
      const refused = await get();
      expect([
        answers,
        refused.status,
        refused.headers.get(WEB_READ_STATUS_HEADER),
      ]).toEqual([answers, 403, null]);
    }
  });

  test("a page that never ends is cut at the size, and one that stalls at the time", async () => {
    const chunk = new Uint8Array(1024 * 1024);
    const upstreamPort = serve(
      () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              controller.enqueue(chunk);
            },
          }),
        ),
    );
    const endless = reading(
      { url: `http://page.test:${upstreamPort}/`, target: "/" },
      { upstreamPort },
    );
    const cut = await (await endless.get()).arrayBuffer();
    expect(cut.byteLength).toBe(MAX_WEB_READ_BYTES);

    const deadlines: number[] = [];
    const silentPort = serve(() => new Promise<Response>(() => {}));
    const stalled = reading(
      { url: `http://page.test:${silentPort}/`, target: "/" },
      {
        upstreamPort: silentPort,
        exchangeDeadline: (ms) => {
          deadlines.push(ms);
          return AbortSignal.timeout(50);
        },
      },
    );
    const ended = await stalled.get();
    expect(ended.headers.get(WEB_READ_STATUS_HEADER)).toBeNull();
    expect(ended.status).toBeGreaterThanOrEqual(500);
    expect(deadlines).toEqual([20_000]);
  });

  test("an error page is handed on as the address's own answer", async () => {
    const answer = await webReadAnswer(new Response("gone", { status: 404 }));
    expect([
      answer.status,
      answer.headers.get(WEB_READ_STATUS_HEADER),
      await answer.text(),
    ]).toEqual([200, "404", "gone"]);
  });
});
