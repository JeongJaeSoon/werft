import { MCP_TOOL_PREFIX, WERFT_MCP_SERVER } from "@werft-ai/contracts";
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

/** What the built-in `werft` server's route and claim entry are made with. */
export type WerftMcpDeps = {
  /** The key its grants are signed with. */
  grantKey: Uint8Array;
  /** The tools it serves that read only, by its own names. */
  tools: readonly string[];
  /**
   * Its judged tools, and whether a session gets them, read now: the
   * personal sessions attached to a Slack thread do. Absent, no session is
   * claimed one.
   */
  judged?: {
    tools: readonly string[];
    attached(sessionId: string): Promise<boolean>;
  };
  now?: () => number;
};

/**
 * The `/mcp/werft` route. It reads no release, agent or workspace: every
 * session has the server, and no setting closes it. Only the methods the
 * server answers are routed, tools, resources and prompts alike, and every
 * tool it serves that reads only. A judged tool is called only by a session
 * attached to a thread, read here for each call: what the worker was claimed
 * is not taken for it.
 */
export function werftMcpEgress(
  deps: Omit<WerftMcpDeps, "tools">,
): BuiltinMcpEgress {
  const { judged } = deps;
  return {
    upstreamPath: WERFT_MCP_UPSTREAM_PATH,
    async judge(fenced, rpc) {
      if (
        rpc.method === "tools/call" &&
        rpc.tool !== null &&
        judged?.tools.includes(rpc.tool) === true &&
        !(await judged.attached(fenced.sessionId))
      ) {
        return {
          kind: "refused",
          reason: "tool_not_allowed",
          message: "This session is attached to no thread to post to",
        };
      }
      return {
        kind: "rule",
        rule: { methods: WERFT_MCP_METHODS, tools: "every" },
        toolRefused: "The werft MCP server does not serve this tool",
      };
    },
    grantKey: deps.grantKey,
    ...(deps.now === undefined ? {} : { now: deps.now }),
  };
}

export function createWerftMcpEgress(
  deps: Omit<WerftMcpDeps, "tools"> & BuiltinMcpAudit,
) {
  return createBuiltinMcpEgress(werftMcpEgress(deps), deps);
}

const named = (tools: readonly string[]) =>
  tools.map((tool) => `${MCP_TOOL_PREFIX}${WERFT_MCP_SERVER}__${tool}`);

/**
 * The claim's entry. The tools that read only ride in `trusted`, none of
 * them in `tools`, and the worker leaves the entry out of the checkpoint
 * fingerprint, so neither attaching the server nor its serving another such
 * tool stops a session's checkpoints from restoring. A `judged` tool is in
 * `tools` and never in `trusted`: the worker allows only a trusted one past
 * the engine's permission stage, so the engine judges each call of it. It
 * joins the run's tool list, which the fingerprint holds, so only the
 * sessions that get one are claimed it.
 */
export function claimedWerftMcp(
  tools: readonly string[],
  judged: readonly string[] = [],
): ClaimedMcpServer {
  return {
    name: WERFT_MCP_SERVER,
    endpoint: WERFT_MCP_ENDPOINT,
    binding: werftMcpBinding(),
    tools: named(judged),
    platform: true,
    trusted: named(tools),
  };
}
