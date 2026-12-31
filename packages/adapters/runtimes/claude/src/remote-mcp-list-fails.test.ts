import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { serveFakeMcp } from "@werft-ai/testkit/fakes/google-mcp";
import { remoteMcpRelay } from "./remote-mcp.ts";

// The worker ends on a rejection nobody waited for, so each listing that
// fails here has to leave none.
const unhandled: unknown[] = [];
const seen = (error: unknown) => void unhandled.push(error);
const cleanups: (() => Promise<unknown>)[] = [];
beforeEach(() => {
  unhandled.length = 0;
  process.on("unhandledRejection", seen);
});
afterEach(async () => {
  process.off("unhandledRejection", seen);
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

type Listing = "lists" | "fails" | Promise<"lists" | "fails">;

/** A relay of a server and its parts, each with one tool of its own name. */
async function relayed({
  own,
  part,
  optional,
}: Partial<Record<"own" | "part" | "optional", Listing>>) {
  const listings: Record<string, Listing | undefined> = { own, part, optional };
  const asked: string[] = [];
  const proxy = serveFakeMcp(async (request) => {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const { id, method } = (await request.json()) as {
      id?: number;
      method: string;
    };
    const name = new URL(request.url).pathname.slice(1);
    if (id === undefined) return new Response(null, { status: 202 });
    const answer = (result: unknown) =>
      Response.json({ jsonrpc: "2.0", id, result });
    if (method === "initialize") {
      return answer({
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name, version: "1" },
      });
    }
    asked.push(name);
    return (await listings[name]) === "lists"
      ? answer({ tools: [{ name, inputSchema: { type: "object" } }] })
      : new Response("down", { status: 500 });
  });
  cleanups.push(proxy.stop);
  const relay = remoteMcpRelay({
    name: "plain",
    url: `${proxy.url}/own`,
    parts: [
      ...(part === undefined ? [] : [{ url: `${proxy.url}/part` }]),
      ...(optional === undefined
        ? []
        : [{ url: `${proxy.url}/optional`, optionalTools: ["optional"] }]),
    ],
    token: randomUUID(),
    tools: ["own", "part", "optional"].map((tool) => `mcp__plain__${tool}`),
  });
  const [engineSide, relaySide] = InMemoryTransport.createLinkedPair();
  await relay.instance.connect(relaySide);
  const engine = new Client({ name: "engine", version: "1" });
  await engine.connect(engineSide);
  const names = async () =>
    (await engine.listTools()).tools.map(({ name }) => name);
  return { names, asked, relaySide };
}

/** Long enough for an answer of this process to arrive and be let go. */
const settled = () => Bun.sleep(100);

test.each([
  ["without parts", {}],
  ["with a part", { part: "lists" }],
  ["with an optional part", { part: "lists", optional: "lists" }],
] as const)(
  "a server %s whose listing fails is told so to the engine alone",
  async (_, others) => {
    const { names, asked } = await relayed({ own: "fails", ...others });
    await expect(names()).rejects.toThrow();
    await settled();
    expect(asked).toContain("own");
    expect(unhandled).toEqual([]);
  },
);

test.each([
  ["", {}, ["own"]],
  [" beside an optional one", { optional: "lists" }, ["own", "optional"]],
] as const)(
  "a part whose listing fails%s takes away its own tools alone",
  async (_, others, left) => {
    const { names, asked } = await relayed({
      own: "lists",
      part: "fails",
      ...others,
    });
    expect(await names()).toEqual([...left]);
    await settled();
    expect(asked).toContain("part");
    expect(unhandled).toEqual([]);
  },
);

test.each([
  ["fails late", "fails"],
  ["lists late, once the engine is gone,", "lists"],
] as const)(
  "an optional part that %s takes away its own tools alone",
  async (_, outcome) => {
    const late = Promise.withResolvers<"lists" | "fails">();
    const { names, asked, relaySide } = await relayed({
      own: "lists",
      part: "lists",
      optional: late.promise,
    });
    expect(await names()).toEqual(["own", "part"]);
    let told = 0;
    relaySide.send = async () => {
      told += 1;
      throw new Error("the engine is gone");
    };
    late.resolve(outcome);
    await settled();
    expect(asked).toContain("optional");
    expect(told).toBe(outcome === "lists" ? 1 : 0);
    expect(unhandled).toEqual([]);
  },
);
