import type { WorkerCapabilities } from "@werft-ai/contracts";
import type { ClaimInput, ClaimResult } from "./ports/worker-unit-of-work.ts";

type Uncarried = Extract<ClaimResult, { outcome: `${string}_unsupported` }>;

/**
 * What a claim answers when this worker cannot carry the session yet: 503,
 * retryable, and nothing consumed. The session waits for a worker that
 * announces the capability, so it never runs without what it holds.
 */
export const UNCARRIED_CLAIMS: Record<Uncarried["outcome"], string> = {
  // `user_env`: the session never runs without its variables.
  user_env_unsupported:
    "The session holds variables and this worker does not carry them yet",
  // `workspace_mcp`: it never runs without those servers.
  workspace_mcp_unsupported:
    "The session has workspace MCP servers and this worker does not carry them yet",
  // `workspace_mcp_wide`.
  workspace_mcp_wide_unsupported:
    "The session has more workspace MCP servers than this worker carries yet",
  // `workspace_mcp_ordered`: more servers than its claim schema takes, or
  // servers left out that it would not tell the engine of.
  workspace_mcp_ordered_unsupported:
    "The session's workspace MCP servers are sized, not counted, and this worker does not carry them that way yet",
  // `qualified_extension_names`.
  qualified_extension_names_unsupported:
    "The session has a repository skill named <source>:<name> and this worker does not take such names yet",
  // `renamed_extension_plugins`.
  renamed_extension_plugins_unsupported:
    "The session's skills need a plugin renamed and this worker does not rename plugins yet",
};

/**
 * The claim's announced capabilities that decide which sessions it may bind,
 * and how its `egress_report` token is issued.
 */
export function claimCapabilitiesOf(
  capabilities: WorkerCapabilities | undefined,
): Pick<
  ClaimInput,
  | "userEnv"
  | "workspaceMcp"
  | "workspaceMcpWide"
  | "workspaceMcpOrdered"
  | "qualifiedExtensionNames"
  | "renamedExtensionPlugins"
  | "egressStartBind"
> {
  const on = <K extends string>(key: K, announced: true | undefined) =>
    announced === true ? ({ [key]: true } as { [P in K]: true }) : {};
  return {
    ...on("userEnv", capabilities?.user_env),
    ...on("workspaceMcp", capabilities?.workspace_mcp),
    ...on("workspaceMcpWide", capabilities?.workspace_mcp_wide),
    ...on("workspaceMcpOrdered", capabilities?.workspace_mcp_ordered),
    ...on("qualifiedExtensionNames", capabilities?.qualified_extension_names),
    ...on("renamedExtensionPlugins", capabilities?.renamed_extension_plugins),
    ...on("egressStartBind", capabilities?.egress_start_bind),
  };
}
