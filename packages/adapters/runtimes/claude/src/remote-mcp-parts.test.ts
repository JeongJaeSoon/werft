import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { OPTIONAL_MCP_PARTS } from "@werft-ai/contracts";
import {
  createFakeGoogleMcp,
  type FakeGoogleService,
  serveFakeMcp,
} from "@werft-ai/testkit/fakes/google-mcp";
import type { McpAsk } from "./mcp-ask.ts";
import { askThrough, remoteMcpRelay } from "./remote-mcp.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/**
 * The proxy's routes of one registered server, `down` refused. `slides` is
 * what its route does; without it the server has no such part.
 */
async function googleDrive(
  tools: string[],
  down?: FakeGoogleService,
  slides?: () => Promise<Response | null>,
) {
  const bearer = randomUUID();
  const google = createFakeGoogleMcp({ accepts: (sent) => sent === bearer });
  const services: Record<string, FakeGoogleService> = {
    "/mcp/google-drive": "drive",
    "/mcp/google-drive/docs": "docs",
    "/mcp/google-drive/sheets": "sheets",
  };
  let slidesAsked = 0;
  const proxy = serveFakeMcp(async (request) => {
    const { pathname } = new URL(request.url);
    if (slides !== undefined && pathname === "/mcp/google-drive/slides") {
      slidesAsked += 1;
      return (await slides()) ?? google.handle("slides", request);
    }
    const service = services[pathname];
    return service === undefined || service === down
      ? new Response("no such credential route\n", { status: 404 })
      : google.handle(service, request);
  });
  cleanups.push(proxy.stop);
  const url = `${proxy.url}/mcp/google-drive`;
  const relay = remoteMcpRelay({
    name: "google-drive",
    url,
    parts: [
      { url: `${url}/docs` },
      { url: `${url}/sheets` },
      ...(slides === undefined
        ? []
        : [
            {
              url: `${url}/slides`,
              optionalTools: OPTIONAL_MCP_PARTS.slides ?? [],
            },
          ]),
    ],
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
  return { engine, google, asked, slidesAsked: () => slidesAsked };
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

  const never = () => new Promise<null>(() => {});
  const names = async (engine: Client) =>
    (await engine.listTools({}, { timeout: 5_000 })).tools.map(
      ({ name }) => name,
    );

  test("slides is not asked for a run that exposes none of its tools", async () => {
    const { engine, slidesAsked } = await googleDrive(TOOLS, undefined, never);
    expect(await names(engine)).toEqual(TOOLS);
    expect(slidesAsked()).toBe(0);
  });

  test.each([
    ["refuses", async () => new Response("", { status: 403 })],
    ["never answers", never],
  ])("slides that %s takes away its own tools alone", async (_, slides) => {
    const { engine } = await googleDrive(
      [...TOOLS, "read_presentation"],
      undefined,
      slides,
    );
    expect(await names(engine)).toEqual(TOOLS);
  });

  test("slides that answers late is listed once it has, and called where it was listed", async () => {
    const opened = Promise.withResolvers<null>();
    const { engine, google, slidesAsked } = await googleDrive(
      [...TOOLS, "read_presentation"],
      undefined,
      () => opened.promise,
    );
    expect(engine.getServerCapabilities()?.tools?.listChanged).toBe(true);
    const changed = Promise.withResolvers<void>();
    engine.setNotificationHandler(ToolListChangedNotificationSchema, () =>
      changed.resolve(),
    );
    expect(await names(engine)).toEqual(TOOLS);
    opened.resolve(null);
    await changed.promise;
    const before = slidesAsked();
    expect(await names(engine)).toEqual([...TOOLS, "read_presentation"]);
    expect(slidesAsked()).toBe(before);
    await engine.callTool({
      name: "read_presentation",
      arguments: { presentationId: "p" },
    });
    expect(google.calls().map(({ service }) => service)).toEqual(["slides"]);
  });
});
