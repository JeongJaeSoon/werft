import { afterEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  accountMark,
  startAccountAuthorizer,
  startAccountMcpServer,
} from "@werft-ai/testkit/fakes/account-mcp";
import { startCredentialProxy } from "../apps/egress-proxy/src/credential.ts";
import { createProxyLogger } from "../apps/egress-proxy/src/logger.ts";
import { remoteMcpRelay } from "../packages/adapters/runtimes/claude/src/remote-mcp.ts";

// The worker's own MCP relay against the egress proxy, while the account a
// session's calls go out on changes: the engine is told nothing of it, and
// the server is sent each call once.

const servers: Array<{ stop(force?: boolean): void }> = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

async function world() {
  const up = startAccountMcpServer();
  const authorizer = startAccountAuthorizer(up);
  const proxy = startCredentialProxy({
    authorizer: {
      url: authorizer.url,
      token: randomBytes(24).toString("hex"),
    },
    hostname: "127.0.0.1",
    logger: createProxyLogger("info", () => {}),
    policy: {
      allow: [],
      allowPrivate: [{ host: "upstream.test", port: up.port }],
    },
    port: 0,
    resolve: async (host) => (host === "upstream.test" ? ["127.0.0.1"] : []),
  });
  servers.push(up, authorizer, proxy);
  const relay = remoteMcpRelay({
    name: "docs",
    url: `http://127.0.0.1:${proxy.port}/mcp/docs`,
    token: randomBytes(24).toString("hex"),
    tools: ["mcp__docs__whoami"],
  });
  const [engineSide, relaySide] = InMemoryTransport.createLinkedPair();
  await relay.instance.connect(relaySide);
  const engine = new Client({ name: "engine", version: "1" });
  await engine.connect(engineSide);
  const whoami = async () => {
    const { isError, content } = await engine.callTool({ name: "whoami" });
    const [said] = content as { text: string }[];
    return isError ? { failed: said?.text } : said?.text;
  };
  const sent = (method: string) =>
    up.seen.filter((one) => one.method === method).length;
  return { up, now: authorizer.now, engine, whoami, sent };
}

test("a call after the account changed is answered on the new one, at once and sent once", async () => {
  const { now, whoami, sent } = await world();
  expect(await whoami()).toBe(now.account);
  for (const calls of [2, 3]) {
    now.account = accountMark();
    expect(await whoami()).toBe(now.account);
    expect(sent("tools/call")).toBe(calls);
    expect(sent("initialize")).toBe(calls);
  }
  expect(await whoami()).toBe(now.account);
  expect(sent("initialize")).toBe(3);
});

test("the tools are listed again after the account changed", async () => {
  const { now, engine } = await world();
  await engine.listTools();
  now.account = accountMark();
  const { tools } = await engine.listTools();
  expect(tools.map((tool) => tool.name)).toEqual(["whoami"]);
});

test("calls refused together are each answered, and one under way ends on the account it went out on", async () => {
  const { up, now, whoami, sent } = await world();
  const first = now.account;
  up.hold();
  const before = whoami();
  while (up.held.length < 1) await Bun.sleep(5);
  now.account = accountMark();
  const together = [whoami(), whoami(), whoami()];
  while (up.held.length < 4) await Bun.sleep(5);
  for (const go of up.held) go();
  expect(await Promise.all(together)).toEqual(
    together.map(() => now.account as string),
  );
  expect(await before).toBe(first);
  expect(sent("tools/call")).toBe(4);
});

test("a session begun before accounts were marked goes on once they are", async () => {
  const { now, whoami } = await world();
  now.account = undefined;
  expect(await whoami()).toBe("undefined");
  now.account = accountMark();
  expect(await whoami()).toBe(now.account);
  expect(await whoami()).toBe(now.account);
});

test.each(["initialize", "notifications/initialized"])(
  "a call whose new session fails at %s is not sent, and the next one begins it again",
  async (method) => {
    const { up, now, whoami, sent } = await world();
    await whoami();
    now.account = accountMark();
    up.fail(method);
    expect(await whoami()).toMatchObject({
      failed: expect.stringContaining("not now"),
    });
    expect(sent("tools/call")).toBe(1);
    up.fail();
    expect(await whoami()).toBe(now.account);
    expect(sent("tools/call")).toBe(2);
  },
);

test.each(["initialize", "notifications/initialized"])(
  "an account changed again during %s is sent nothing in the session begun on the one before",
  async (method) => {
    const { up, now, whoami, sent } = await world();
    await whoami();
    now.account = accountMark();
    const third = accountMark();
    up.during(method, () => {
      now.account = third;
    });
    expect(await whoami()).toMatchObject({
      failed: expect.stringContaining("Session not found"),
    });
    expect(sent("tools/call")).toBe(1);
    expect(await whoami()).toBe(third);

    const calls = up.seen.filter((one) => one.session !== null);
    const accountOf = new Map(calls.map((one) => [one.session, one.account]));
    for (const { session, account } of calls) {
      expect(account).toBe(accountOf.get(session) ?? null);
    }
    // None began on the second account and went on as the third.
    const onThird = up.seen.filter(
      (one) => one.account === `Bearer for-${third}`,
    );
    expect(onThird.map((one) => one.method)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/call",
    ]);
  },
);

test("a server that gives out sessions no more is called without one", async () => {
  const { up, now, whoami } = await world();
  await whoami();
  now.account = accountMark();
  up.keepNone();
  for (let call = 0; call < 2; call++) {
    expect(await whoami()).toBe(now.account);
  }
});

test("a call the server itself turned away is not sent again", async () => {
  const { up, whoami, sent } = await world();
  await whoami();
  up.forget();
  expect(await whoami()).toMatchObject({
    failed: expect.stringContaining("no such session"),
  });
  expect(sent("tools/call")).toBe(2);
  expect(sent("initialize")).toBe(1);
});
