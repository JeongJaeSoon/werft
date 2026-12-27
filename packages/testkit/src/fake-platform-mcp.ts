import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";

export const FAKE_PLATFORM_INSTRUCTIONS =
  "FAKE_PLATFORM_INSTRUCTIONS Ask this server first about the platform.";
export const FAKE_PLATFORM_RESOURCE = "fake://guide";

export type FakePlatformMcp = {
  readonly url: string;
  /** tools/call requests that reached the tool. */
  calls(): number;
  /** tools/list requests answered. */
  lists(): number;
  stop(): Promise<void>;
};

/**
 * An MCP server shaped like the platform's own, stateless streamable HTTP on
 * a loopback port: it says what it is for (`instructions`) and has one tool
 * (`probe`), one resource and one prompt. A missing or wrong bearer is 401.
 * It can refuse its first requests and answer its handshake late, as a server
 * that is slow to come up does.
 */
export function startFakePlatformMcp(options: {
  bearer: string;
  instructions?: string;
  /** The first requests, this many, are answered 503. */
  refuseFirst?: number;
  /** How long an `initialize` waits for its answer. */
  handshakeDelayMs?: number;
  /** Nothing to serve: its instructions alone, no tool, resource or prompt. */
  bare?: boolean;
  /** The tool's name instead of `probe`. */
  tool?: string;
  /** The `_meta` of `probe`'s entry in `tools/list`, read at each request. */
  probeMeta?: () => Record<string, unknown> | undefined;
}): FakePlatformMcp {
  let calls = 0;
  let lists = 0;
  let refusals = options.refuseFirst ?? 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.headers.get("authorization") !== `Bearer ${options.bearer}`) {
        return new Response("unauthorized", { status: 401 });
      }
      if (refusals > 0) {
        refusals -= 1;
        return new Response("unavailable", { status: 503 });
      }
      const asked = (await request
        .clone()
        .json()
        .catch(() => undefined)) as { method?: unknown } | undefined;
      if (asked?.method === "tools/list") lists += 1;
      if (
        options.handshakeDelayMs !== undefined &&
        asked?.method === "initialize"
      ) {
        await Bun.sleep(options.handshakeDelayMs);
      }
      const mcp = new McpServer(
        { name: "fake-platform", version: "1" },
        { instructions: options.instructions ?? FAKE_PLATFORM_INSTRUCTIONS },
      );
      if (options.bare !== true) serve(mcp);
      // No session id generator: stateless, a server per request.
      const transport = new WebStandardStreamableHTTPServerTransport({
        enableJsonResponse: true,
      });
      await mcp.connect(transport as Transport);
      return transport.handleRequest(request);
    },
  });
  function serve(mcp: McpServer) {
    const meta = options.probeMeta?.();
    mcp.registerTool(
      options.tool ?? "probe",
      {
        description: "Says the platform server answered",
        ...(meta === undefined ? {} : { _meta: meta }),
      },
      async () => {
        calls += 1;
        return { content: [{ type: "text", text: "probe:ok" }] };
      },
    );
    mcp.registerResource(
      "guide",
      FAKE_PLATFORM_RESOURCE,
      { mimeType: "text/plain" },
      async (uri) => ({
        contents: [{ uri: uri.href, text: "resource:ok" }],
      }),
    );
    mcp.registerPrompt("check", { description: "A check to run" }, () => ({
      messages: [
        { role: "user", content: { type: "text", text: "prompt:ok" } },
      ],
    }));
  }
  return {
    url: `http://127.0.0.1:${server.port}/mcp`,
    calls: () => calls,
    lists: () => lists,
    stop: async () => {
      await server.stop(true);
    },
  };
}
