import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RequestOptions } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  CallToolRequestSchema,
  type CallToolResult,
  CallToolResultSchema,
  GetPromptRequestSchema,
  InitializeRequestSchema,
  type InitializeResult,
  LATEST_PROTOCOL_VERSION,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  SUPPORTED_PROTOCOL_VERSIONS,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import {
  type AgentError,
  agentError,
  agentErrorJson,
  READS_ERROR_TYPE,
} from "@werft-ai/contracts/agent-error";
import {
  builtinWerft,
  type McpServerPart,
  withinHandshakeWait,
} from "@werft-ai/runtime-core";
import { callThatAsks, type McpAskHost, wantsToAsk } from "./mcp-ask.ts";
import {
  fetchReadingRefusals,
  McpHttpError,
  mcpFailure,
} from "./mcp-failures.ts";
import {
  type FilesPlace,
  fillFileArguments,
  saveResultFiles,
  withFileHints,
} from "./mcp-files.ts";

const CALL_TIMEOUT_MS = 30 * 60_000;
const MAX_LIST_PAGES = 50;
/** The engine asks a person about every call of a tool listed with this. */
const ASKS_PERSON = "anthropic/requiresUserInteraction";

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

/** How long past the others a part they go on without is waited for. */
const OPTIONAL_PART_WAIT_MS = 1_000;

/**
 * What an optional part lists, or nothing when it takes longer than `needed`
 * and a moment more; `late` then tells the engine to list again once it came.
 */
async function listedSoonAfter(
  needed: Promise<unknown>,
  listing: Promise<Tool[]>,
  late: (tools: Tool[]) => void,
): Promise<Tool[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = needed.then(
    () =>
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), OPTIONAL_PART_WAIT_MS);
      }),
  );
  const listed = await Promise.race([listing, waited]);
  clearTimeout(timer);
  if (listed !== null) return listed;
  void listing.then((tools) => {
    if (tools.length > 0) late(tools);
  });
  return [];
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

const askHosts = new WeakMap<McpServer, McpAskHost>();

/** Has the relays among `servers` put what their servers ask to `host`. */
export function askThrough(
  servers: Record<string, unknown> | undefined,
  host: McpAskHost,
): void {
  for (const server of Object.values(servers ?? {})) {
    const instance = (server as { instance?: unknown } | null)?.instance;
    if (instance instanceof McpServer) askHosts.set(instance, host);
  }
}

const listings = new WeakMap<
  McpServer,
  {
    /** The server's name; null for a part of Werft. */
    server: string | null;
    unlisted: ReadonlyMap<string, AgentError>;
    answered: Promise<void>;
  }
>();

/** How long a turn waits to hear which servers have no tools to give. */
const UNLISTED_WAIT_MS = 1_000;

/**
 * Why servers among `servers` give the engine no tools. One that has not
 * answered yet is waited for a moment, and is not among them after it.
 */
export async function unlistedServers(
  servers: Record<string, unknown> | undefined,
  waitMs = UNLISTED_WAIT_MS,
): Promise<{ server: string | null; error: AgentError }[]> {
  const all = Object.values(servers ?? {}).flatMap((server) => {
    const instance = (server as { instance?: unknown } | null)?.instance;
    const listing =
      instance instanceof McpServer ? listings.get(instance) : undefined;
    return listing === undefined ? [] : [listing];
  });
  if (all.length === 0) return [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all(all.map(({ answered }) => answered)),
    new Promise((resolve) => {
      timer = setTimeout(resolve, waitMs);
    }),
  ]);
  clearTimeout(timer);
  return all.flatMap(({ server, unlisted }) =>
    [...unlisted.values()].map((error) => ({ server, error })),
  );
}

/** The engine's id of the tool call, as it names it to a server. */
function toolUseIdOf(meta: Record<string, unknown> | undefined) {
  const id = meta?.["claudecode/toolUseId"];
  return typeof id === "string" ? id : undefined;
}

export type RemoteMcpServer = {
  /** The registry name: the engine names its tools `mcp__<name>__<tool>`. */
  name: string;
  /** The egress proxy's route for this server. */
  url: string;
  /** The other servers it stands for, their tools under its name. */
  parts?: readonly McpServerPart[];
  /** See `PlatformMcpServer`. */
  fileInstead?: boolean;
  /** The attempt's egress token for that route. */
  token: string;
  /** The `mcp__<name>__<tool>` names the run exposes. */
  tools: readonly string[];
  /**
   * The platform's own server: the engine also gets what the server says of
   * itself (its instructions) and its prompts, and the built-in `werft`
   * server's resources. A remote server
   * an owner named gives the engine its pinned tools and nothing else.
   */
  platform?: boolean;
  /**
   * The `mcp__<name>__<tool>` names a person is asked about before each call:
   * the engine is told so of them whatever the server says, in every mode.
   */
  asks?: readonly string[];
  /** `PlatformMcpServer.confirms`. */
  confirms?: boolean;
  /** How long the engine's handshake waits for a platform server's own. */
  handshakeWaitMs?: number;
  /**
   * Where the session's files are: a call may name one as an argument, and
   * the files of an answer are saved there. Not for a platform server.
   */
  files?: FilesPlace;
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
  const upstreams = new Map<string, Promise<Upstream>>();
  const connected = (url = server.url): Promise<Upstream> => {
    const open = upstreams.get(url);
    if (open !== undefined) return open;
    const opening = (async () => {
      const client = new Client({ name: "werft-worker", version: "1" });
      // The SDK's own transport, typed without exactOptionalPropertyTypes.
      const transport = new StreamableHTTPClientTransport(new URL(url), {
        fetch: fetchReadingRefusals,
        requestInit: { headers: { authorization: `Bearer ${server.token}` } },
      }) as Transport;
      // A transport closed when a wait ran out serves nothing more.
      client.onclose = () => {
        if (upstreams.get(url) === opening) upstreams.delete(url);
      };
      await withinRelayWait(transport, (options) =>
        client.connect(transport, options),
      );
      return { client, transport };
    })();
    upstreams.set(url, opening);
    opening.catch(() => {
      if (upstreams.get(url) === opening) upstreams.delete(url);
    });
    return opening;
  };
  const pinnedToolsAt = async (
    url: string,
    signal: AbortSignal,
  ): Promise<Tool[]> => {
    const { client, transport } = await connected(url);
    const tools: Tool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const answer = await withinRelayWait(
        transport,
        (options) =>
          client.listTools(cursor === undefined ? {} : { cursor }, options),
        signal,
      );
      tools.push(...answer.tools.filter((tool) => pinned.has(tool.name)));
      cursor = answer.nextCursor;
      if (cursor === undefined) break;
    }
    return tools;
  };
  const unlisted = new Map<string, AgentError>();
  const answered = Promise.withResolvers<void>();
  /** The same, with why it failed kept for the turn that starts without it. */
  const listedAt = async (
    url: string,
    signal: AbortSignal,
  ): Promise<Tool[]> => {
    try {
      const tools = await pinnedToolsAt(url, signal);
      unlisted.delete(url);
      return tools;
    } catch (error) {
      unlisted.set(url, mcpFailure(error, "MCP_TOOLS_NOT_LISTED", platform));
      throw error;
    } finally {
      if (url === server.url) answered.resolve();
    }
  };
  const platform = server.platform === true;
  const files = platform ? undefined : server.files;
  const parts = (server.parts ?? []).filter(
    ({ optionalTools }) =>
      optionalTools?.some((name) => pinned.has(name)) ?? true,
  );
  const listed = new Map<string, Tool>();
  /** What a part listed too late, by its address, for the next listing. */
  const came = new Map<string, Tool[]>();
  /** Which of `parts` listed a tool; any other is at `url`. */
  const partOf = new Map<string, string>();
  // The addresses whose first call was refused for a client nobody can ask.
  const asks = new Set<string>();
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
        : { tools: parts.length > 0 ? { listChanged: true } : {} },
    },
  );
  listings.set(relay, {
    server: platform ? null : server.name,
    unlisted,
    answered: answered.promise,
  });
  relay.server.setRequestHandler(ListToolsRequestSchema, async (_, extra) => {
    const own = listedAt(server.url, extra.signal);
    try {
      await connected();
    } catch (error) {
      await own.catch(() => {});
      // The egress refuses the server for this session, as where its answers
      // land: the engine goes on without its tools instead of failing it.
      if (error instanceof McpHttpError && error.status === 403) {
        return { tools: [] };
      }
      throw error;
    }
    // One that does not answer takes its own tools away and no others.
    const asked = parts.map(
      async ({ url }) =>
        came.get(url) ?? listedAt(url, extra.signal).catch((): Tool[] => []),
    );
    const needed = Promise.all([
      own,
      ...asked.filter((_, index) => !parts[index]?.optionalTools),
    ]);
    // Only an optional part waits on it; the listing fails by `own` below.
    needed.catch(() => {});
    const [tools, ...others] = await Promise.all([
      own,
      ...parts.map(({ url, optionalTools }, index) => {
        const listing = asked[index] as Promise<Tool[]>;
        return optionalTools === undefined
          ? listing
          : listedSoonAfter(needed, listing, (late) => {
              came.set(url, late);
              // The server's own: `McpServer`'s leaves its promise to no one,
              // and the engine may be gone by now.
              relay.server.sendToolListChanged().catch(() => {});
            });
      }),
    ]);
    partOf.clear();
    for (const [index, more] of others.entries()) {
      for (const tool of more) {
        if (tools.some(({ name }) => name === tool.name)) continue;
        tools.push(tool);
        partOf.set(tool.name, (parts[index] as McpServerPart).url);
      }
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
    const shown = tools.map((tool) => {
      const { outputSchema, ...rest } = tool;
      // The engine too would hold an answer of a later release to it.
      const told = platform ? rest : tool;
      return server.asks?.includes(`${prefix}${tool.name}`)
        ? { ...told, _meta: { ...tool._meta, [ASKS_PERSON]: true } }
        : told;
    });
    if (files === undefined) return { tools: shown };
    for (const tool of tools) listed.set(tool.name, tool);
    return { tools: shown.map(withFileHints) };
  });
  relay.server.setRequestHandler(
    CallToolRequestSchema,
    async (request, extra): Promise<CallToolResult> => {
      const { name, arguments: input = {} } = request.params;
      if (!pinned.has(name)) {
        return failed(agentErrorJson(agentError("MCP_TOOL_NOT_ALLOWED")));
      }
      try {
        const { args, contents } =
          files === undefined
            ? { args: input, contents: [] }
            : await fillFileArguments(listed.get(name), input, files);
        const host = platform ? undefined : askHosts.get(relay);
        const url = partOf.get(name) ?? server.url;
        const asking = (to: McpAskHost) =>
          callThatAsks(
            {
              name: server.name,
              url,
              token: server.token,
              fileInstead: server.fileInstead,
            },
            {
              toolUseId: toolUseIdOf(request.params._meta),
              engineTool: `${prefix}${name}`,
              input,
              name,
              args,
              contents,
            },
            to,
            {
              call: extra.signal,
              exchange: () =>
                AbortSignal.any([
                  extra.signal,
                  AbortSignal.timeout(CALL_TIMEOUT_MS),
                ]),
            },
          );
        const plain = async (): Promise<CallToolResult> => {
          const { client } = await connected(url);
          const options = { signal: extra.signal, timeout: CALL_TIMEOUT_MS };
          const params = { ...request.params, arguments: args };
          if (!platform) {
            return (await client.callTool(
              params,
              undefined,
              options,
            )) as CallToolResult;
          }
          // Not `callTool`: it holds the answer to the schema this server
          // listed, and an API of another release may answer with more.
          return await client.request(
            {
              method: "tools/call",
              params: {
                ...params,
                _meta: { ...params._meta, [READS_ERROR_TYPE]: true },
              },
            },
            CallToolResultSchema,
            options,
          );
        };
        // Turned down once, the call would have used its person's allow up.
        const allowed =
          server.confirms === true &&
          host?.takeAllowed?.(toolUseIdOf(request.params._meta) ?? "") === true;
        let result: CallToolResult;
        if (host !== undefined && (asks.has(url) || allowed)) {
          result = await asking(host);
        } else {
          try {
            result = await plain();
          } catch (error) {
            if (host === undefined || !wantsToAsk(error)) throw error;
            asks.add(url);
            result = await asking(host);
          }
        }
        return files === undefined
          ? result
          : await saveResultFiles(result, name, files);
      } catch (error) {
        return failed(
          agentErrorJson(mcpFailure(error, "MCP_ANSWER_FAILED", platform)),
        );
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
          await withinHandshakeWait(() => connected(), server.handshakeWaitMs)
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

function failed(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}
