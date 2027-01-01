import { afterEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { agentError } from "@werft-ai/contracts/agent-error";
import { mint } from "@werft-ai/system/wire-values";
import { startFakeEgressAuthorizer } from "@werft-ai/testkit/fakes/egress-authorizer";
import { startCredentialProxy } from "./credential.ts";
import type { ProxyLogger } from "./logger.ts";
import { startEgressProxy } from "./proxy.ts";
import { createToldReporter, TOLD_ERRORS_PATH } from "./told-report.ts";

const BEARER = randomBytes(20).toString("hex");
const SESSION_TOKEN = randomBytes(20).toString("hex");
const nothing = () => {};
const silent: ProxyLogger = {
  debug: nothing,
  error: nothing,
  info: nothing,
  warn: nothing,
};

const running: Array<{ stop(force?: boolean): void }> = [];
afterEach(() => {
  for (const server of running.splice(0)) server.stop(true);
});

type Report = {
  token: string;
  told: Array<{ error: { code: string }; names: string[] }>;
};

/** An API that takes `ms` to keep a report, and refuses every credential. */
function api(ms = 0, refusal: object = {}) {
  const kept: Report[] = [];
  const server = startFakeEgressAuthorizer(async ({ path, headers, body }) => {
    if (path !== TOLD_ERRORS_PATH) {
      return Response.json(refusal, { status: 403 });
    }
    expect(headers.get("authorization")).toBe(`Bearer ${BEARER}`);
    await Bun.sleep(ms);
    kept.push(JSON.parse(body) as Report);
    return new Response(null, { status: 204 });
  });
  running.push(server);
  const { url } = server;
  const tell = (waitMs?: number) =>
    createToldReporter({
      authorizerUrl: url,
      token: BEARER,
      logger: silent,
      ...(waitMs === undefined ? {} : { waitMs }),
    });
  return { kept, url, tell };
}

async function forwardProxy(tellAgent: ReturnType<typeof createToldReporter>) {
  const proxy = await startEgressProxy({
    logger: silent,
    policy: { allow: [], allowPrivate: [] },
    port: 0,
    resolve: async () => [],
    selfAddresses: () => [],
    tellAgent,
  });
  running.push(proxy);
  return async (url: string, trace?: string) => {
    const answer = await fetch(url, {
      proxy: `http://${trace === undefined ? "" : `${trace}:none@`}127.0.0.1:${proxy.port}`,
      tls: { rejectUnauthorized: false },
    }).catch(() => null);
    return answer?.status;
  };
}

test("a refused address is kept, by the token that asked, before the client is answered", async () => {
  const { kept, tell } = api(50);
  const ask = await forwardProxy(tell(5_000));
  const trace = mint("egressTraceId");
  expect(await ask("http://blocked.example/secret?q=1", trace)).toBe(403);
  const report = {
    token: trace,
    told: [
      {
        error: agentError("ADDRESS_NOT_ALLOWED", {
          fill: { host: "blocked.example" },
        }),
        names: ["blocked.example"],
      },
    ],
  };
  expect(kept).toEqual([report]);
  await ask("https://blocked.example/", trace);
  expect(kept).toEqual([report, report]);
});

test("a request of no attempt's, and an API that is slow, still get their answer", async () => {
  const { kept, tell } = api(5_000);
  const ask = await forwardProxy(tell(20));
  expect(await ask("http://blocked.example/")).toBe(403);
  const started = performance.now();
  expect(await ask("http://blocked.example/", mint("egressTraceId"))).toBe(403);
  expect(performance.now() - started).toBeLessThan(2_000);
  expect(kept).toEqual([]);
});

const fill = { host: "a.example" };

test("an address not reached is kept, and what another service answered is not", () => {
  const { tell } = api();
  const say = (error: ReturnType<typeof agentError>) =>
    tell()(SESSION_TOKEN, [{ error, names: ["a.example"] }]);
  for (const error of [
    agentError("ADDRESS_NOT_RESOLVED", { fill }),
    agentError("ADDRESS_NOT_CONNECTED", { fill }),
    agentError("ADDRESS_CERTIFICATE_UNVERIFIED", { fill }),
    agentError("ADDRESS_UNREACHED", { fill }),
    // A code of a newer API's is one it made.
    { code: "of_later", message: "No.", next: "stop" } as const,
  ]) {
    expect(say(error)).toBeInstanceOf(Promise);
  }
  expect(say(agentError("MCP_ACCOUNT_REFUSED"))).toBeUndefined();
});

test("an address reached after all is reported once, after the report of not reaching it", async () => {
  const { kept, tell } = api(20);
  const say = tell(5_000);
  const error = agentError("ADDRESS_NOT_CONNECTED", { fill });
  expect(say.reached?.(SESSION_TOKEN, "a.example")).toBeUndefined();
  void say(SESSION_TOKEN, [{ error, names: ["a.example"] }]);
  expect(say.reached?.(SESSION_TOKEN, "b.example")).toBeUndefined();
  expect(say.reached?.(mint("egressTraceId"), "a.example")).toBeUndefined();
  await say.reached?.(SESSION_TOKEN, "a.example");
  expect(kept as unknown[]).toEqual([
    { token: SESSION_TOKEN, told: [{ error, names: ["a.example"] }] },
    { token: SESSION_TOKEN, told: [], reached: ["a.example"] },
  ]);
  expect(say.reached?.(SESSION_TOKEN, "a.example")).toBeUndefined();
});

test("a blocked address stays kept when it is opened and reached", async () => {
  const { kept, tell } = api();
  const say = tell(5_000);
  const error = agentError("ADDRESS_NOT_ALLOWED", { fill });
  await say(SESSION_TOKEN, [{ error, names: ["a.example"] }]);
  expect(say.reached?.(SESSION_TOKEN, "a.example")).toBeUndefined();
  expect(kept).toHaveLength(1);
});

test("the same thing asked for many times over at once is one report", async () => {
  const { kept, tell } = api(20);
  const say = tell(5_000);
  const error = agentError("ADDRESS_NOT_ALLOWED", {
    fill: { host: "a.example" },
  });
  const told = [{ error, names: ["a.example"] }];
  await Promise.all(
    Array.from({ length: 100 }, () => say(SESSION_TOKEN, told)),
  );
  expect(kept).toHaveLength(1);
  await say(SESSION_TOKEN, told);
  expect(kept).toHaveLength(2);
});

test("a credential route's refusal is kept with what its client calls it, and a model call's is not", async () => {
  const { kept, url, tell } = api(20, {
    details: { reason_code: "packages_off", cause: "switched_off" },
  });
  const server = startCredentialProxy({
    authorizer: { url, token: BEARER },
    hostname: "127.0.0.1",
    logger: silent,
    policy: { allow: [], allowPrivate: [] },
    port: 0,
    tellAgent: tell(5_000),
  });
  running.push(server);
  const ask = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.port}${path}`, {
      headers: { authorization: `Bearer ${SESSION_TOKEN}` },
      ...init,
    });
    await response.body?.cancel();
    return response.status;
  };
  const namesOf = () =>
    kept.splice(0).map(({ token, told: [told] }) => {
      expect(token).toBe(SESSION_TOKEN);
      return [told?.error.code, ...(told?.names ?? [])];
    });
  expect(await ask("/packages/npm/@types%2fnode")).toBe(403);
  expect(await ask("/packages/pypi/simple/requests/")).toBe(403);
  // Go sends its token in the path.
  expect(
    await ask(`/packages/go/_token/${SESSION_TOKEN}/example.com/m/@v/list`, {
      headers: {},
    }),
  ).toBe(403);
  expect(namesOf()).toEqual([
    ["packages_off", "@types/node"],
    ["packages_off", "requests"],
    ["packages_off", "example.com/m"],
  ]);
  await ask("/v1/messages", { method: "POST", body: "{}" });
  expect(kept).toEqual([]);
});

test("a refused repository is kept under the path git shows of it", async () => {
  const { kept, url, tell } = api();
  const server = startCredentialProxy({
    authorizer: { url, token: BEARER },
    hostname: "127.0.0.1",
    logger: silent,
    policy: { allow: [], allowPrivate: [] },
    port: 0,
    tellAgent: tell(5_000),
  });
  running.push(server);
  const response = await fetch(
    `http://127.0.0.1:${server.port}/repository/app/.git/info/refs?service=git-upload-pack`,
    { headers: { authorization: `Bearer ${SESSION_TOKEN}` } },
  );
  expect(response.status).toBe(403);
  expect(kept[0]?.told).toMatchObject([
    { error: { code: "forbidden" }, names: ["repository/app"] },
  ]);
});
