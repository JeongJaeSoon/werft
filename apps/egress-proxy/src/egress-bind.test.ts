import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { mint } from "@werft-ai/system/wire-values";
import {
  addressKeys,
  addressMemory,
  denyOf,
  installationHosts,
  installationRefusal,
  privateRefusal,
} from "./credential.ts";
import { createForwardAllow } from "./forward-allow.ts";
import type { ProxyLogger } from "./logger.ts";
import { type EgressProxyServer, startEgressProxy } from "./proxy.ts";

const silent: ProxyLogger = {
  debug() {},
  error() {},
  info() {},
  warn() {},
};

const basic = (password: string) => `Basic ${btoa(`werft:${password}`)}`;

type Served = { status: number; body?: unknown };

const authority = {
  forward: (): Served => ({ status: 200, body: { bound: true } }),
  asked: [] as unknown[],
};

let authorizer: ReturnType<typeof Bun.serve>;
let proxy: EgressProxyServer;
let bare: EgressProxyServer;
const dialled: string[] = [];

beforeAll(async () => {
  authorizer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname !== "/forward") {
        return new Response(null, { status: 404 });
      }
      authority.asked.push(await request.json());
      const served = authority.forward();
      return served.body === undefined
        ? new Response(null, { status: served.status })
        : Response.json(served.body, { status: served.status });
    },
  });
  const options = {
    selfAddresses: () => [],
    logger: silent,
    policy: { allow: [], allowPrivate: [] },
    port: 0,
    resolve: async () => ["93.184.216.34"],
    connect: () => {
      dialled.push("dialled");
      throw new Error("nothing is dialled");
    },
  };
  proxy = await startEgressProxy({
    ...options,
    forwardAllow: createForwardAllow({
      authorizerUrl: `http://127.0.0.1:${authorizer.port}`,
      token: crypto.randomUUID(),
      logger: silent,
      resolve: async () => [],
      rules: {
        addressKeys,
        addressMemory,
        denyOf,
        installationHosts,
        installationRefusal,
        privateRefusal,
      },
    }),
  });
  bare = await startEgressProxy(options);
});

afterAll(() => {
  proxy.stop();
  bare.stop();
  authorizer.stop(true);
});

beforeEach(() => {
  authority.forward = () => ({ status: 200, body: { bound: true } });
  authority.asked.length = 0;
  dialled.length = 0;
});

const reportToken = () => mint("egressTraceId");

/** One request straight to the proxy, as the worker sends its bind. */
async function bind(
  server: EgressProxyServer,
  headers: Record<string, string>,
  body?: string,
) {
  const response = await fetch(`http://127.0.0.1:${server.port}/egress-bind`, {
    method: "POST",
    headers,
    ...(body === undefined ? {} : { body }),
  });
  return {
    status: response.status,
    retry: response.headers.get("retry-after"),
    text: await response.text(),
  };
}

describe("a worker's POST /egress-bind", () => {
  test("is sent on with the peer the proxy saw, and 200 once bound", async () => {
    const token = reportToken();
    const answer = await bind(proxy, { "proxy-authorization": basic(token) });
    expect(answer.status).toBe(200);
    expect(authority.asked).toEqual([
      { token, client: "127.0.0.1", start: true },
    ]);
    expect(answer.text.includes(token)).toBe(false);
    expect(dialled).toEqual([]);
  });

  test("a refusal is 403, a token held to another address 409, and nothing is dialled", async () => {
    for (const [body, status] of [
      [{ bound: false, elsewhere: false }, 403],
      [{ bound: false, elsewhere: true }, 409],
    ] as const) {
      authority.forward = () => ({ status: 200, body });
      const answer = await bind(proxy, {
        "proxy-authorization": basic(reportToken()),
      });
      expect(answer.status).toBe(status);
    }
    expect(dialled).toEqual([]);
  });

  test("an API that cannot answer, or answers in no shape, is 503 to ask again", async () => {
    for (const served of [
      { status: 503 },
      // An API from before the bind: its strict question refuses the body.
      { status: 400 },
      { status: 200, body: { decision: "allow" } },
    ]) {
      authority.forward = () => served;
      const answer = await bind(proxy, {
        "proxy-authorization": basic(reportToken()),
      });
      expect([answer.status, answer.retry]).toEqual([503, "1"]);
    }
  });

  test("no report token, or a body, is refused unasked", async () => {
    expect((await bind(proxy, {})).status).toBe(403);
    expect(
      (
        await bind(proxy, {
          "proxy-authorization": basic("not-a-report-token"),
        })
      ).status,
    ).toBe(403);
    expect(
      (await bind(proxy, { "proxy-authorization": basic(reportToken()) }, "{}"))
        .status,
    ).toBe(400);
    expect(authority.asked).toEqual([]);
  });

  test("a proxy that asks no authorizer has nothing to bind", async () => {
    const answer = await bind(bare, {
      "proxy-authorization": basic(reportToken()),
    });
    expect(answer.status).toBe(404);
    expect(authority.asked).toEqual([]);
  });
});
