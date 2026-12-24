import { afterEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { startCredentialProxy } from "./credential.ts";
import { parseGrant } from "./credential-grant.ts";
import { createProxyLogger } from "./logger.ts";

// Which of an MCP server's sessions a request goes on with once the account
// its calls go out on changed, seen by the server.

const AUTHORIZER_SECRET = randomBytes(24).toString("hex");
const WORKER_SECRET = randomBytes(24).toString("hex");
const accountOf = () => randomBytes(8).toString("hex");
const servers: Array<{ stop(force?: boolean): void }> = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

type Seen = {
  method: string;
  session: string | null;
  account: string | null;
};

/** An MCP server that knows its sessions, each its own credential's. */
function mcpServer() {
  const seen: Seen[] = [];
  const sessions = new Map<string, string | null>();
  const held: Array<() => void> = [];
  let holding = false;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { method, id } = (await request.json()) as {
        method: string;
        id: number;
      };
      const account = request.headers.get("authorization");
      const session = request.headers.get("mcp-session-id");
      seen.push({ method, session, account });
      if (method === "initialize") {
        const begun = `s.${randomUUID()}`;
        sessions.set(begun, account);
        return Response.json(
          { jsonrpc: "2.0", id, result: {} },
          { headers: { "mcp-session-id": begun } },
        );
      }
      if (session === null || sessions.get(session) !== account) {
        return new Response("whose session is this?", { status: 400 });
      }
      if (holding) await new Promise<void>((go) => held.push(go));
      // Not the credential itself: the proxy relays no answer that has it.
      const as = account?.replace("Bearer for-", "");
      return Response.json({ jsonrpc: "2.0", id, result: { as } });
    },
  });
  servers.push(server);
  return {
    port: server.port ?? 0,
    seen,
    hold: () => {
      holding = true;
    },
    held,
  };
}

/** The authorizer: grants on `now.account`, a session of another refused. */
function world() {
  const up = mcpServer();
  const now: { account: string | undefined } = { account: accountOf() };
  let regrants = 0;
  const authorizer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { regrant } = (await request.json()) as { regrant?: boolean };
      if (regrant) regrants++;
      const of = request.headers.get("x-werft-mcp-session-account");
      if (
        now.account !== undefined &&
        of !== null &&
        of !== now.account &&
        !regrant
      ) {
        return Response.json(
          {
            code: "FORBIDDEN",
            message: "x",
            details: { reason_code: "mcp_session_moved" },
          },
          { status: 403 },
        );
      }
      return Response.json({
        session_id: "sess-1",
        attempt_id: "att-1",
        upstream: {
          url: `http://upstream.test:${up.port}/mcp`,
          headers: [["authorization", `Bearer for-${now.account}`]],
          ...(now.account === undefined ? {} : { account: now.account }),
        },
      });
    },
  });
  servers.push(authorizer);
  const proxy = startCredentialProxy({
    authorizer: {
      url: `http://127.0.0.1:${authorizer.port}`,
      token: AUTHORIZER_SECRET,
    },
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
  servers.push(proxy);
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
  return {
    up,
    now,
    regrants: () => regrants,
    send,
    /** As an engine does told its session is not known. */
    forget: () => {
      session = null;
    },
  };
}

test("consecutive calls on one account go on in the one session the server gave", async () => {
  const { up, send } = world();
  await send("initialize");
  expect((await send("tools/call")).status).toBe(200);
  expect((await send("tools/call")).status).toBe(200);
  const [, first, second] = up.seen;
  expect(first?.session).toStartWith("s.");
  expect(second).toEqual(first as Seen);
});

test("once the account changed, there or back, the server is sent no session of the other's, and a new one begun answers the call", async () => {
  const { up, now, send, forget } = world();
  const first = now.account;
  await send("initialize");
  await send("tools/call");
  for (const account of [accountOf(), first]) {
    now.account = account;
    const asked = up.seen.length;
    // What an MCP client takes for its session being gone.
    expect(await send("tools/call")).toEqual({
      status: 404,
      body: {
        jsonrpc: "2.0",
        error: { code: -32001, message: "Session not found" },
        id: null,
      },
    });
    expect(up.seen).toHaveLength(asked);
    forget();
    await send("initialize");
    expect(await send("tools/call")).toMatchObject({
      status: 200,
      body: { result: { as: account } },
    });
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
  now.account = accountOf();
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
