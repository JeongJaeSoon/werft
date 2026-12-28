import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RequestOptions } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  CallToolRequestSchema,
  type CallToolResult,
  ErrorCode,
  GetPromptRequestSchema,
  InitializeRequestSchema,
  type InitializeResult,
  LATEST_PROTOCOL_VERSION,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  SUPPORTED_PROTOCOL_VERSIONS,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import {
  agentError,
  agentErrorJson,
  readAgentError,
} from "@werft-ai/contracts/agent-error";
import {
  builtinWerft,
  messageOf,
  withinHandshakeWait,
} from "@werft-ai/runtime-core";

const CALL_TIMEOUT_MS = 30 * 60_000;
const MAX_LIST_PAGES = 50;

/**
 * How long a relay request other than a tool call waits for its answer. The
 * egress proxy holds an exchange for its turn up to its longest grade hold
 * (`LINE_HOLD_MS.first` in apps/egress-proxy/src/provider-line-hold.ts, which
 * this package cannot import) and then answers it itself; on top of that, the
 * SDK's own 60 s for the server's answer. Under it, a request given up while
 * it waits would be sent again and stand in the line twice.
 */
export const RELAY_REQUEST_WAIT_MS = 240_000 + 60_000;

/**
 * `ask` on `transport`, given up once the relay wait is out by closing the
 * transport: that ends the request's fetch, which would otherwise keep its
 * place in the proxy's line, and sends no cancellation that would stand in
 * the line after it.
 */
async function withinRelayWait<T>(
  transport: Transport,
  ask: (options: RequestOptions) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const timer = setTimeout(() => void transport.close(), RELAY_REQUEST_WAIT_MS);
  try {
    // Past the close: the SDK's own timeout sends that cancellation.
    return await ask({
      timeout: 2 * RELAY_REQUEST_WAIT_MS,
      ...(signal === undefined ? {} : { signal }),
    });
  } finally {
    clearTimeout(timer);
  }
}

type Upstream = { client: Client; transport: Transport };

const listedDescriptions = new WeakMap<McpServer, Map<string, string>>();

/**
 * The descriptions the relays among `servers` were last given for their
 * pinned tools, by engine name. The engine passes them on nowhere: its init
 * and `mcpServerStatus()` carry tool names only.
 */
export function relayedToolDescriptions(
  servers: Record<string, unknown> | undefined,
): ReadonlyMap<string, string> {
  const descriptions = new Map<string, string>();
  for (const server of Object.values(servers ?? {})) {
    const instance = (server as { instance?: unknown } | null)?.instance;
    if (!(instance instanceof McpServer)) continue;
    for (const entry of listedDescriptions.get(instance) ?? []) {
      descriptions.set(...entry);
    }
  }
  return descriptions;
}

export type RemoteMcpServer = {
  /** The registry name: the engine names its tools `mcp__<name>__<tool>`. */
  name: string;
  /** The egress proxy's route for this server. */
  url: string;
  /** The attempt's egress token for that route. */
  token: string;
  /** The `mcp__<name>__<tool>` names the run exposes. */
  tools: readonly string[];
  /**
   * The platform's own server: the engine also gets what the server says of
   * itself (its instructions) and its prompts, and the built-in `werft`
   * server's resources. A remote server
   * an administrator named gives the engine its pinned tools and nothing else.
   */
  platform?: boolean;
  /** How long the engine's handshake waits for a platform server's own. */
  handshakeWaitMs?: number;
};

/**
 * A remote MCP server as an in-process one: the engine talks to this relay,
 * and the relay talks to the egress proxy with the attempt's token. The
 * token stays in this process, never in the engine's argv or environment,
 * where `--mcp-config` would have put it. The engine sees only the tools the
 * run exposes; the proxy refuses any other call on its own.
 */
export function remoteMcpRelay(server: RemoteMcpServer): {
  type: "sdk";
  name: string;
  instance: McpServer;
} {
  const prefix = `mcp__${server.name}__`;
  const pinned = new Set(
    server.tools
      .filter((name) => name.startsWith(prefix))
      .map((name) => name.slice(prefix.length)),
  );
  let upstream: Promise<Upstream> | undefined;
  const connected = (): Promise<Upstream> => {
    if (upstream !== undefined) return upstream;
    const opening = (async () => {
      const client = new Client({ name: "werft-worker", version: "1" });
      // The SDK's own transport, typed without exactOptionalPropertyTypes.
      const transport = new StreamableHTTPClientTransport(new URL(server.url), {
        requestInit: { headers: { authorization: `Bearer ${server.token}` } },
      }) as Transport;
      // A transport closed when a wait ran out serves nothing more.
      client.onclose = () => {
        if (upstream === opening) upstream = undefined;
      };
      await withinRelayWait(transport, (options) =>
        client.connect(transport, options),
      );
      return { client, transport };
    })();
    upstream = opening;
    opening.catch(() => {
      if (upstream === opening) upstream = undefined;
    });
    return opening;
  };
  const platform = server.platform === true;
  // The run lets the engine's resource tools run unasked; they reach only
  // the built-in `werft` server's resources because no other relay has any.
  const resources = builtinWerft(server);
  const relay = new McpServer(
    { name: server.name, version: "1" },
    {
      // What a handler may be registered for; the handshake below tells the
      // engine only what the server itself has.
      capabilities: platform
        ? { tools: {}, ...(resources ? { resources: {} } : {}), prompts: {} }
        : { tools: {} },
    },
  );
  relay.server.setRequestHandler(ListToolsRequestSchema, async (_, extra) => {
    let client: Client;
    let transport: Transport;
    try {
      ({ client, transport } = await connected());
    } catch (error) {
      // The egress refuses the server for this session, as where its answers
      // land: the engine goes on without its tools instead of failing it.
      if (error instanceof StreamableHTTPError && error.code === 403) {
        return { tools: [] };
      }
      throw error;
    }
    const tools: Tool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const listed = await withinRelayWait(
        transport,
        (options) =>
          client.listTools(cursor === undefined ? {} : { cursor }, options),
        extra.signal,
      );
      tools.push(...listed.tools.filter((tool) => pinned.has(tool.name)));
      cursor = listed.nextCursor;
      if (cursor === undefined) break;
    }
    listedDescriptions.set(
      relay,
      new Map(
        tools.flatMap((tool) =>
          typeof tool.description === "string"
            ? [[`${prefix}${tool.name}`, tool.description] as const]
            : [],
        ),
      ),
    );
    return { tools };
  });
  relay.server.setRequestHandler(
    CallToolRequestSchema,
    async (request, extra): Promise<CallToolResult> => {
      const { name } = request.params;
      if (!pinned.has(name)) {
        return failed(agentErrorJson(agentError("MCP_TOOL_NOT_ALLOWED")));
      }
      try {
        const { client } = await connected();
        return (await client.callTool(request.params, undefined, {
          signal: extra.signal,
          timeout: CALL_TIMEOUT_MS,
        })) as CallToolResult;
      } catch (error) {
        return failed(toldOf(error));
      }
    },
  );
  if (platform) {
    // The engine's handshake waits for the server's, so what the server says
    // of itself reaches the engine as its own. A server that has not answered
    // by the end of the wait is shown with its tools alone.
    relay.server.setRequestHandler(
      InitializeRequestSchema,
      async (request): Promise<InitializeResult> => {
        const asked = request.params.protocolVersion;
        const client = (
          await withinHandshakeWait(connected, server.handshakeWaitMs)
        )?.client;
        const served = client?.getServerCapabilities();
        const instructions = client?.getInstructions();
        return {
          protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(asked)
            ? asked
            : LATEST_PROTOCOL_VERSION,
          capabilities: {
            tools: {},
            ...(resources && served?.resources !== undefined
              ? { resources: {} }
              : {}),
            ...(served?.prompts === undefined ? {} : { prompts: {} }),
          },
          serverInfo: { name: server.name, version: "1" },
          ...(instructions === undefined || instructions === ""
            ? {}
            : { instructions }),
        };
      },
    );
    // Read-only and the platform's own: passed through as the server answers.
    const passed = async <T>(
      ask: (client: Client, options: RequestOptions) => Promise<T>,
      signal: AbortSignal,
    ): Promise<T> => {
      const { client, transport } = await connected();
      return withinRelayWait(
        transport,
        (options) => ask(client, options),
        signal,
      );
    };
    if (resources) {
      relay.server.setRequestHandler(
        ListResourcesRequestSchema,
        (request, extra) =>
          passed(
            (client, options) => client.listResources(request.params, options),
            extra.signal,
          ),
      );
      relay.server.setRequestHandler(
        ListResourceTemplatesRequestSchema,
        (request, extra) =>
          passed(
            (client, options) =>
              client.listResourceTemplates(request.params, options),
            extra.signal,
          ),
      );
      relay.server.setRequestHandler(
        ReadResourceRequestSchema,
        (request, extra) =>
          passed(
            (client, options) => client.readResource(request.params, options),
            extra.signal,
          ),
      );
    }
    relay.server.setRequestHandler(ListPromptsRequestSchema, (request, extra) =>
      passed(
        (client, options) => client.listPrompts(request.params, options),
        extra.signal,
      ),
    );
    relay.server.setRequestHandler(GetPromptRequestSchema, (request, extra) =>
      passed(
        (client, options) => client.getPrompt(request.params, options),
        extra.signal,
      ),
    );
  }
  return { type: "sdk", name: server.name, instance: relay };
}

/**
 * What the agent reads of a call that failed: the egress proxy's own error
 * without what the SDK writes before it, else the words as they came. No
 * answer at all has no words of the server's.
 */
function toldOf(error: unknown): string {
  const words = messageOf(error);
  if (error instanceof StreamableHTTPError) {
    const at = words.indexOf('{"error":');
    if (at === -1) return words;
    try {
      const told = readAgentError(JSON.parse(words.slice(at)).error);
      return told === null ? words : agentErrorJson(told);
    } catch {
      return words;
    }
  }
  return error instanceof McpError &&
    (error.code === ErrorCode.RequestTimeout ||
      error.code === ErrorCode.ConnectionClosed)
    ? agentErrorJson(agentError("MCP_UNANSWERED"))
    : words;
}

function failed(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}
