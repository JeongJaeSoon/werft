import { afterEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  type AccountMcpRequest,
  accountMark,
  startAccountAuthorizer,
  startAccountMcpServer,
} from "@werft-ai/testkit/fakes/account-mcp";
import { startCredentialProxy } from "./credential.ts";
import { parseGrant } from "./credential-grant.ts";
import { createProxyLogger } from "./logger.ts";

// Which of an MCP server's sessions a request goes on with once the account
// its calls go out on changed, seen by the server. The worker's own client
// against the same proxy: tests/mcp-session-renewal.test.ts.

const AUTHORIZER_SECRET = randomBytes(24).toString("hex");
const WORKER_SECRET = randomBytes(24).toString("hex");
const servers: Array<{ stop(force?: boolean): void }> = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

function world() {
  const up = startAccountMcpServer();
  const authorizer = startAccountAuthorizer(up);
  const proxy = startCredentialProxy({
    authorizer: { url: authorizer.url, token: AUTHORIZER_SECRET },
    hostname: "127.0.0.1",
    logger: createProxyLogger("info", () => {}),
    policy: {
      allow: [],
      allowPrivate: [{ host: "upstream.test", port: up.port }],
    },
    port: 0,
    regrantIntervalMs: 20,
    resolve: async (host) => (host === "upstream.test" ? ["127.0.0.1"] : []),
  });
  servers.push(up, authorizer, proxy);
  let session: string | null = null;
  const send = async (method: string) => {
    const response = await fetch(`http://127.0.0.1:${proxy.port}/mcp/docs`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${WORKER_SECRET}`,
        "content-type": "application/json",
        ...(session === null ? {} : { "mcp-session-id": session }),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: method === "tools/call" ? { name: "whoami" } : {},
      }),
    });
    session = response.headers.get("mcp-session-id") ?? session;
    return { status: response.status, body: await response.json() };
  };
  return { up, now: authorizer.now, regrants: authorizer.regrants, send };
}

test("consecutive calls on one account go on in the one session the server gave", async () => {
  const { up, send } = world();
  await send("initialize");
  expect((await send("tools/call")).status).toBe(200);
  expect((await send("tools/call")).status).toBe(200);
  const [, first, second] = up.seen;
  expect(first?.session).toStartWith("s.");
  expect(second).toEqual(first as AccountMcpRequest);
});

test("once the account changed, there or back, the call goes once, in a new session, and the calls after it go on in that one", async () => {
  const { up, now, send } = world();
  const first = now.account;
  await send("initialize");
  await send("tools/call");
  for (const account of [accountMark(), first]) {
    now.account = account;
    const asked = up.seen.length;
    for (const _ of [1, 2]) {
      expect(await send("tools/call")).toMatchObject({
        status: 200,
        body: { result: { as: account } },
      });
    }
    expect(up.seen.slice(asked).map((one) => one.method)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/call",
      "tools/call",
    ]);
  }
  const begunOn = new Map<string | null, string | null>();
  for (const { method, session, account } of up.seen) {
    if (method === "initialize") expect(session).toBeNull();
    else expect(begunOn.get(session) ?? account).toBe(account);
    begunOn.set(session, account);
  }
});

test("a call under way when the account changes ends on the one it went out on", async () => {
  const { up, now, send, regrants } = world();
  const first = now.account;
  await send("initialize");
  up.hold();
  const calling = send("tools/call");
  while (up.held.length === 0) await Bun.sleep(5);
  now.account = accountMark();
  const asked = regrants();
  while (regrants() < asked + 2) await Bun.sleep(5);
  for (const go of up.held) go();
  expect(await calling).toMatchObject({
    status: 200,
    body: { result: { as: first } },
  });
  expect(up.seen).toHaveLength(2);
});

test("an API that marks no account has the server's ids relayed as they are", async () => {
  const { up, now, send } = world();
  now.account = undefined;
  await send("initialize");
  expect((await send("tools/call")).status).toBe(200);
  expect(up.seen[1]?.session).toStartWith("s.");
});

test("a mark it cannot read is a grant it cannot keep to", () => {
  const grant = (account: unknown) =>
    parseGrant({
      session_id: "s",
      attempt_id: "a",
      upstream: { url: "https://docs.test/mcp", headers: [], account },
    });
  expect(grant("0123456789abcdef")?.account).toBe("0123456789abcdef");
  for (const account of [null, 1, "", "0123", "0123456789abcdeF", "a b"]) {
    expect(grant(account)).toBeNull();
  }
});
