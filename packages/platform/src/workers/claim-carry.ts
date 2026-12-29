import type { WorkerCapabilities } from "@werft-ai/contracts";
import type { ClaimInput, ClaimResult } from "./ports/worker-unit-of-work.ts";

type Uncarried = Extract<ClaimResult, { outcome: `${string}_unsupported` }>;

/**
 * What a claim answers when this worker cannot carry the session yet: 503,
 * retryable, and nothing consumed. The session waits for a worker that
 * announces the capability, so it never runs without what it holds.
 */
export const UNCARRIED_CLAIMS: Record<Uncarried["outcome"], string> = {
  // `workspace_mcp`: it never runs without those servers.
  workspace_mcp_unsupported:
    "The session has workspace MCP servers and this worker does not carry them yet",
  workspace_mcp_wide_unsupported:
    "The session has more workspace MCP servers than this worker carries yet",
  // `workspace_mcp_ordered`: more servers than its claim schema takes, or
  // servers left out that it would not tell the engine of.
  workspace_mcp_ordered_unsupported:
    "The session's workspace MCP servers are sized, not counted, and this worker does not carry them that way yet",
  qualified_extension_names_unsupported:
    "The session has a repository skill named <source>:<name> and this worker does not take such names yet",
  renamed_extension_plugins_unsupported:
    "The session's skills need a plugin renamed and this worker does not rename plugins yet",
  workspace_restore_unsupported:
    "The session goes on without its earlier conversation and this worker does not bring its workspace back, or start it over, without one yet",
  remote_base_restore_unsupported:
    "The session's checkpoint leaves out history its remote has and this worker does not fetch a remote base yet",
  attached_base_restore_unsupported:
    "The session's checkpoint leaves out history a repository it attached has and this worker does not fetch one from there yet",
};

/**
 * The claim's announced capabilities that decide which sessions it may bind.
 * `user_env` decides nothing: no claim carries variables.
 */
export function claimCapabilitiesOf(
  capabilities: WorkerCapabilities | undefined,
): Pick<
  ClaimInput,
  | "workspaceMcp"
  | "workspaceMcpWide"
  | "workspaceMcpOrdered"
  | "qualifiedExtensionNames"
  | "renamedExtensionPlugins"
  | "workspaceRestore"
  | "workspaceStale"
  | "workspaceReuse"
  | "remoteBaseRestore"
  | "attachedBaseRestore"
  | "sessionEnvironment"
  | "attachedEnvironment"
  | "reportsRepositoryCommands"
  | "checksFiles"
> {
  const on = <K extends string>(key: K, announced: true | undefined) =>
    announced === true ? ({ [key]: true } as { [P in K]: true }) : {};
  return {
    ...on("sessionEnvironment", capabilities?.session_shell_environment),
    ...on("attachedEnvironment", capabilities?.attached_environment),
    // The report tool is the built-in `werft` server's.
    ...on(
      "reportsRepositoryCommands",
      capabilities?.session_environment && capabilities.werft_mcp,
    ),
    ...on("checksFiles", capabilities?.file_check),
    ...on("workspaceMcp", capabilities?.workspace_mcp),
    ...on("workspaceMcpWide", capabilities?.workspace_mcp_wide),
    ...on("workspaceMcpOrdered", capabilities?.workspace_mcp_ordered),
    ...on("qualifiedExtensionNames", capabilities?.qualified_extension_names),
    ...on("renamedExtensionPlugins", capabilities?.renamed_extension_plugins),
    ...on("workspaceRestore", capabilities?.workspace_restore),
    ...on("workspaceStale", capabilities?.workspace_stale),
    ...on("workspaceReuse", capabilities?.workspace_reuse),
    ...on("remoteBaseRestore", capabilities?.remote_base_restore),
    ...on("attachedBaseRestore", capabilities?.attached_base_restore),
  };
}
