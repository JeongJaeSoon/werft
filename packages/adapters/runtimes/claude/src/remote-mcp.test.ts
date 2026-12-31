import { afterEach, describe, expect, jest, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";
import { agentError, agentErrorJson } from "@werft-ai/contracts/agent-error";
import {
  type FakeMcp,
  sha256Hex,
  startFakeMcp,
} from "@werft-ai/testkit/fake-mcp";
import {
  FAKE_PLATFORM_INSTRUCTIONS,
  FAKE_PLATFORM_RESOURCE,
  type FakePlatformMcp,
  startFakePlatformMcp,
} from "@werft-ai/testkit/fake-platform-mcp";
import { relayedToolDescriptions, remoteMcpRelay } from "./remote-mcp.ts";

const BEARER = "service-account-value-for-the-relay-test";

let fake: FakeMcp | undefined;
afterEach(async () => {
  await fake?.stop();
  fake = undefined;
});

async function through(options: {
  token: string;
  tools: string[];
  asks?: string[];
}) {
  fake = await startFakeMcp({ bearer: BEARER, marker: "m1" });
  const relay = remoteMcpRelay({
    name: "fake",
    url: `http://127.0.0.1:${fake.port}/mcp`,
    token: options.token,
    tools: options.tools,
    ...(options.asks === undefined ? {} : { asks: options.asks }),
  });
  const [engineSide, relaySide] = InMemoryTransport.createLinkedPair();
  await relay.instance.connect(relaySide);
  const engine = new Client({ name: "engine", version: "1" });
  await engine.connect(engineSide);
  return { engine, relay };
}

describe("remoteMcpRelay for a platform server", () => {
  const ROUTE = "route-bearer-for-the-platform-test";
  let platform: FakePlatformMcp | undefined;
  afterEach(async () => {
    await platform?.stop();
    platform = undefined;
  });

  async function engineOf(options: {
    platform: boolean;
    name?: string;
    url?: string;
    handshakeWaitMs?: number;
  }) {
    const name = options.name ?? "werft";
    platform = startFakePlatformMcp({ bearer: ROUTE });
    const relay = remoteMcpRelay({
      name,
      url: options.url ?? platform.url,
      token: ROUTE,
      tools: [`mcp__${name}__probe`],
      ...(options.platform ? { platform: true } : {}),
      ...(options.handshakeWaitMs === undefined
        ? {}
        : { handshakeWaitMs: options.handshakeWaitMs }),
    });
    const [engineSide, relaySide] = InMemoryTransport.createLinkedPair();
    await relay.instance.connect(relaySide);
    const engine = new Client({ name: "engine", version: "1" });
    await engine.connect(engineSide);
    return engine;
  }

  test("the engine's handshake carries the server's own instructions and what it serves", async () => {
    const engine = await engineOf({ platform: true });
    expect(engine.getInstructions()).toBe(FAKE_PLATFORM_INSTRUCTIONS);
    expect(engine.getServerCapabilities()).toEqual({
      tools: {},
      resources: {},
      prompts: {},
    });
    expect(engine.getServerVersion()).toEqual({ name: "werft", version: "1" });
  });

  test("its resources and prompts pass as the server answers them", async () => {
    const engine = await engineOf({ platform: true });
    expect((await engine.listResources()).resources.map((r) => r.uri)).toEqual([
      FAKE_PLATFORM_RESOURCE,
    ]);
    expect(
      (await engine.readResource({ uri: FAKE_PLATFORM_RESOURCE })).contents,
    ).toEqual([{ uri: FAKE_PLATFORM_RESOURCE, text: "resource:ok" }]);
    expect((await engine.listPrompts()).prompts.map((p) => p.name)).toEqual([
      "check",
    ]);
    expect((await engine.getPrompt({ name: "check" })).messages).toEqual([
      { role: "user", content: { type: "text", text: "prompt:ok" } },
    ]);
    expect((await engine.listTools()).tools.map((t) => t.name)).toEqual([
      "probe",
    ]);
  });

  test("another platform server passes its instructions and prompts, and no resource", async () => {
    const engine = await engineOf({ platform: true, name: "docs" });
    expect(engine.getInstructions()).toBe(FAKE_PLATFORM_INSTRUCTIONS);
    expect(engine.getServerCapabilities()).toEqual({ tools: {}, prompts: {} });
    await expect(engine.listResources()).rejects.toThrow();
    await expect(
      engine.readResource({ uri: FAKE_PLATFORM_RESOURCE }),
    ).rejects.toThrow();
    expect((await engine.listPrompts()).prompts.map((p) => p.name)).toEqual([
      "check",
    ]);
  });

  test("a server that is not the platform's gives the engine its tools and nothing it says of itself", async () => {
    const engine = await engineOf({ platform: false });
    expect(engine.getInstructions()).toBeUndefined();
    expect(engine.getServerCapabilities()).toEqual({ tools: {} });
    await expect(engine.listResources()).rejects.toThrow();
    await expect(engine.listPrompts()).rejects.toThrow();
  });

  test("a platform server that does not answer is shown with its tools alone, and the engine still starts", async () => {
    const engine = await engineOf({
      platform: true,
      url: "http://127.0.0.1:9/mcp",
      handshakeWaitMs: 200,
    });
    expect(engine.getInstructions()).toBeUndefined();
    expect(engine.getServerCapabilities()).toEqual({ tools: {} });
  });
});

describe("remoteMcpRelay", () => {
  test("lists and calls only the pinned tools, with the route's bearer", async () => {
    const { engine } = await through({
      token: BEARER,
      tools: ["Read", "mcp__fake__whoami", "mcp__other__whoami"],
    });
    const listed = await engine.listTools();
    expect(listed.tools.map((tool) => tool.name)).toEqual(["whoami"]);
    expect(await engine.callTool({ name: "whoami" })).toMatchObject({
      content: [{ type: "text", text: "ok:m1" }],
    });
    expect(await engine.callTool({ name: "other" })).toMatchObject({
      isError: true,
    });
    expect(fake?.calls()).toEqual({
      calls: 1,
      authorization_sha256: [sha256Hex(BEARER)],
    });
  });

  test("[보안] marks the tools a person is asked about before each call, and no other", async () => {
    const { engine } = await through({
      token: BEARER,
      tools: ["mcp__fake__whoami", "mcp__fake__other"],
      asks: ["mcp__fake__other", "mcp__docs__whoami"],
    });
    const marks = (await engine.listTools()).tools.map((tool) => [
      tool.name,
      tool._meta?.["anthropic/requiresUserInteraction"],
    ]);
    expect(marks).toEqual([
      ["whoami", undefined],
      ["other", true],
    ]);
  });

  test("keeps the descriptions of the tools it last listed, by engine name", async () => {
    const { engine, relay } = await through({
      token: BEARER,
      tools: ["mcp__fake__whoami"],
    });
    const servers = { fake: relay, plain: { command: "local-mcp" } };
    expect([...relayedToolDescriptions(servers)]).toEqual([]);
    await engine.listTools();
    expect([...relayedToolDescriptions(servers)]).toEqual([
      ["mcp__fake__whoami", "Says who the server thinks is calling"],
    ]);
    expect(relayedToolDescriptions(undefined).size).toBe(0);
  });

  test("a refused upstream is a tool error naming the refusal", async () => {
    const { engine } = await through({
      token: "not-the-bearer",
      tools: ["mcp__fake__whoami"],
    });
    const result = await engine.callTool({ name: "whoami" });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("unauthorized");
    expect(fake?.calls().calls).toBe(0);
  });

  test("a server the egress refuses (403) lists no tools and the engine goes on; its calls are tool errors that say why", async () => {
    const said = "connected tools cannot be used for now";
    const refusing = Bun.serve({
      port: 0,
      fetch: () => new Response(`refused: ${said}\n`, { status: 403 }),
    });
    try {
      const relay = remoteMcpRelay({
        name: "fake",
        url: `http://127.0.0.1:${refusing.port}/mcp`,
        token: "route-token",
        tools: ["mcp__fake__whoami"],
      });
      const [engineSide, relaySide] = InMemoryTransport.createLinkedPair();
      await relay.instance.connect(relaySide);
      const engine = new Client({ name: "engine", version: "1" });
      await engine.connect(engineSide);
      expect((await engine.listTools()).tools).toEqual([]);
      const result = await engine.callTool({ name: "whoami" });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain(said);
    } finally {
      await refusing.stop(true);
    }
  });

  test("the egress proxy's error for a refused account (401) fails the listing instead of emptying it, and a call is a tool error of that error alone", async () => {
    const said = agentErrorJson(agentError("MCP_ACCOUNT_REFUSED"));
    const unauthorized = Bun.serve({
      port: 0,
      fetch: () => new Response(`${said}\n`, { status: 401 }),
    });
    try {
      const relay = remoteMcpRelay({
        name: "fake",
        url: `http://127.0.0.1:${unauthorized.port}/mcp`,
        token: "egress-token",
        tools: ["mcp__fake__whoami"],
      });
      const [engineSide, relaySide] = InMemoryTransport.createLinkedPair();
      await relay.instance.connect(relaySide);
      const engine = new Client({ name: "engine", version: "1" });
      await engine.connect(engineSide);
      await expect(engine.listTools()).rejects.toThrow(said);
      const result = await engine.callTool({ name: "whoami" });
      expect(result.isError).toBe(true);
      expect(result.content).toEqual([{ type: "text", text: said }]);
    } finally {
      await unauthorized.stop(true);
    }
  });

  test("any other failure to list stays an error", async () => {
    const { engine } = await through({
      token: "not-the-route-bearer",
      tools: ["mcp__fake__whoami"],
    });
    await expect(engine.listTools()).rejects.toThrow();
  });
});

describe("a relay request the egress proxy holds in its line", () => {
  /**
   * An MCP server whose `initialize` is answered only once released, as the
   * proxy holds a request for its turn. It records each POST's method, and
   * each request whose sender ended it.
   */
  function heldServer() {
    const methods: string[] = [];
    const ended: string[] = [];
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        if (request.method !== "POST") {
          return new Response(null, { status: 405 });
        }
        const message = (await request.json()) as {
          id?: number;
          method: string;
        };
        methods.push(message.method);
        if (message.id === undefined) {
          return new Response(null, { status: 202 });
        }
        if (message.method === "initialize") {
          request.signal.addEventListener("abort", () =>
            ended.push(message.method),
          );
          await released;
        }
        return Response.json({
          jsonrpc: "2.0",
          id: message.id,
          result:
            message.method === "initialize"
              ? {
                  protocolVersion: LATEST_PROTOCOL_VERSION,
                  capabilities: { tools: {} },
                  serverInfo: { name: "held", version: "1" },
                }
              : {
                  tools: [{ name: "whoami", inputSchema: { type: "object" } }],
                },
        });
      },
    });
    return { server, port: server.port ?? 0, methods, ended, release };
  }

  async function engineThrough(port: number) {
    const relay = remoteMcpRelay({
      name: "held",
      url: `http://127.0.0.1:${port}/mcp`,
      token: "route-token-of-the-held-test",
      tools: ["mcp__held__whoami"],
    });
    const [engineSide, relaySide] = InMemoryTransport.createLinkedPair();
    await relay.instance.connect(relaySide);
    const engine = new Client({ name: "engine", version: "1" });
    await engine.connect(engineSide);
    return engine;
  }

  /**
   * Turns of the event loop for the sockets while the timers are fake, which
   * stop `Bun.sleep` and every clock too, but not `setImmediate`.
   */
  async function until(done: () => boolean): Promise<void> {
    for (let turn = 0; turn < 5_000 && !done(); turn++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  test("held past the SDK's 60 s, the listing sends one initialize and no cancellation, and goes once the line lets it", async () => {
    const held = heldServer();
    try {
      const engine = await engineThrough(held.port);
      jest.useFakeTimers();
      const listing = engine.listTools(undefined, { timeout: 3_600_000 });
      await until(() => held.methods.length === 1);

      jest.advanceTimersByTime(61_000);
      await until(() => held.methods.length > 1);
      jest.advanceTimersByTime(238_000);
      await until(() => held.methods.length > 1 || held.ended.length > 0);

      expect(held.methods).toEqual(["initialize"]);
      expect(held.ended).toEqual([]);
      held.release();
      expect((await listing).tools.map((tool) => tool.name)).toEqual([
        "whoami",
      ]);
      expect(held.methods).toEqual([
        "initialize",
        "notifications/initialized",
        "tools/list",
      ]);
    } finally {
      jest.useRealTimers();
      held.release();
      await held.server.stop(true);
    }
  });

  test("once 300 s are out, the held request's fetch is ended, nothing more is sent, and the listing fails", async () => {
    const held = heldServer();
    try {
      const engine = await engineThrough(held.port);
      jest.useFakeTimers();
      const listing = engine.listTools(undefined, { timeout: 3_600_000 });
      const failed = listing.then(
        () => false,
        () => true,
      );
      await until(() => held.methods.length === 1);

      jest.advanceTimersByTime(300_000);
      await until(() => held.ended.length === 1);
      await until(() => held.methods.length > 1);

      expect(held.ended).toEqual(["initialize"]);
      expect(held.methods).toEqual(["initialize"]);
      expect(await failed).toBe(true);
    } finally {
      jest.useRealTimers();
      held.release();
      await held.server.stop(true);
    }
  });
});
