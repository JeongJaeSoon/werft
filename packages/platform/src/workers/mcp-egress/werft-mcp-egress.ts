import { MCP_TOOL_PREFIX, WERFT_MCP_SERVER } from "@werft-ai/contracts";
import { agentError } from "@werft-ai/contracts/agent-error";
import {
  builtinMcpPath,
  type ClaimedMcpServer,
  WERFT_MCP_ENDPOINT,
  werftMcpBinding,
} from "../../catalog/index.ts";
import { WERFT_MCP_METHODS } from "../../extensions/index.ts";
import {
  type BuiltinMcpAudit,
  type BuiltinMcpEgress,
  createBuiltinMcpEgress,
} from "./builtin-mcp-egress.ts";

/**
 * Where the proxy sends the built-in `werft` server's exchanges: a path,
 * which it resolves against the authorizer it asked, a listener no worker
 * reaches.
 */
export const WERFT_MCP_UPSTREAM_PATH = builtinMcpPath(WERFT_MCP_SERVER);

/**
 * The `/mcp/werft` route. It reads no release, agent or workspace: every
 * session has the server, and no setting closes it. Only the methods the
 * server answers are routed, tools, resources and prompts alike, and every
 * tool it serves; the server reads only.
 */
export function werftMcpEgress(deps: {
  grantKey: () => Promise<Uint8Array>;
  now?: () => number;
}): BuiltinMcpEgress {
  return {
    upstreamPath: WERFT_MCP_UPSTREAM_PATH,
    judge: async () => ({
      kind: "rule",
      rule: { methods: WERFT_MCP_METHODS, tools: "every" },
      toolRefused: {
        message: "The werft MCP server does not serve this tool",
        agent: agentError("NOT_FOUND", { fill: { what: "tool of that name" } }),
      },
    }),
    grantKey: deps.grantKey,
    ...(deps.now === undefined ? {} : { now: deps.now }),
  };
}

export function createWerftMcpEgress(
  deps: {
    grantKey: () => Promise<Uint8Array>;
    now?: () => number;
  } & BuiltinMcpAudit,
) {
  return createBuiltinMcpEgress(werftMcpEgress(deps), deps);
}

/**
 * The claim's entry: none of the server's tools is in `tools`. They ride in
 * `trusted`, and the worker leaves the entry out of the checkpoint
 * fingerprint, so neither attaching the server nor its serving another tool
 * stops a session's checkpoints from restoring.
 */
export function claimedWerftMcp(tools: readonly string[]): ClaimedMcpServer {
  return {
    name: WERFT_MCP_SERVER,
    endpoint: WERFT_MCP_ENDPOINT,
    binding: werftMcpBinding(),
    tools: [],
    platform: true,
    trusted: tools.map(
      (tool) => `${MCP_TOOL_PREFIX}${WERFT_MCP_SERVER}__${tool}`,
    ),
  };
}
