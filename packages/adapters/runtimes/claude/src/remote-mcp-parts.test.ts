import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  createFakeGoogleMcp,
  type FakeGoogleService,
} from "@werft-ai/testkit/fakes/google-mcp";
import type { McpAsk } from "./mcp-ask.ts";
import { askThrough, remoteMcpRelay } from "./remote-mcp.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** The proxy's three routes of one registered server, `down` not answering. */
async function googleDrive(tools: string[], down?: FakeGoogleService) {
  const bearer = randomUUID();
  const google = createFakeGoogleMcp({ accepts: (sent) => sent === bearer });
  const services: Record<string, FakeGoogleService> = {
    "/mcp/google-drive": "drive",
    "/mcp/google-drive/docs": "docs",
    "/mcp/google-drive/sheets": "sheets",
  };
  const proxy = Bun.serve({
    port: 0,
    fetch(request) {
      const service = services[new URL(request.url).pathname];
      return service === undefined || service === down
        ? new Response("no such credential route\n", { status: 404 })
        : google.handle(service, request);
    },
  });
  cleanups.push(() => proxy.stop(true));
  const url = `http://127.0.0.1:${proxy.port}/mcp/google-drive`;
  const relay = remoteMcpRelay({
    name: "google-drive",
    url,
    parts: [`${url}/docs`, `${url}/sheets`],
    token: bearer,
    tools: tools.map((tool) => `mcp__google-drive__${tool}`),
  });
  const asked: McpAsk[] = [];
  askThrough(
    { "google-drive": relay },
    {
      ask: async (ask) => {
        asked.push(ask);
        return { choice: "ALLOW_ONCE" };
      },
    },
  );
  const [engineSide, relaySide] = InMemoryTransport.createLinkedPair();
  await relay.instance.connect(relaySide);
  const engine = new Client({ name: "engine", version: "1" });
  await engine.connect(engineSide);
  return { engine, google, asked };
}

const TOOLS = ["list_recent_files", "read_doc", "get_values", "update_values"];

describe("a registered server that stands for more than one", () => {
  test("lists every part's pinned tools under one name and calls each where it was listed", async () => {
    const { engine, google } = await googleDrive(TOOLS);
    const { tools } = await engine.listTools();
    expect(tools.map(({ name }) => name)).toEqual(TOOLS);
    for (const [name, args] of [
      ["get_values", { spreadsheetId: "s", range: "A1" }],
      ["read_doc", { documentId: "d" }],
      ["list_recent_files", {}],
    ] as const) {
      const result = await engine.callTool({ name, arguments: args });
      expect(result.isError).not.toBe(true);
    }
    expect(google.calls().map(({ service, tool }) => [service, tool])).toEqual([
      ["sheets", "get_values"],
      ["docs", "read_doc"],
      ["drive", "list_recent_files"],
    ]);
  });

  test("a part's question is answered to that part", async () => {
    const { engine, google, asked } = await googleDrive(TOOLS);
    await engine.listTools();
    await engine.callTool({
      name: "update_values",
      arguments: { spreadsheetId: "s", range: "A1" },
      _meta: { "claudecode/toolUseId": "tool-1" },
    });
    expect(asked.map(({ tool }) => tool)).toEqual([
      "mcp__google-drive__update_values",
    ]);
    expect(
      google.calls().map(({ service, outcome }) => [service, outcome]),
    ).toEqual([
      ["sheets", "refused"],
      ["sheets", "asked"],
      ["sheets", "ran"],
    ]);
  });

  test("a part that does not answer takes away its own tools alone", async () => {
    const { engine } = await googleDrive(TOOLS, "sheets");
    const { tools } = await engine.listTools();
    expect(tools.map(({ name }) => name)).toEqual([
      "list_recent_files",
      "read_doc",
    ]);
  });
});
