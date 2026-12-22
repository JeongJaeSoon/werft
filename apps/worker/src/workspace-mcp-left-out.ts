import type { RuntimeConfig, StashLeftOut } from "@werft-ai/contracts";
import type { ReplacedWorkspace } from "./replaced-workspace.ts";
import {
  replacedBaseInputLine,
  stashInputLine,
  unrestoredInputLine,
} from "./unrestored-input.ts";

const NAMES_SHOWN = 20;

const WHY = {
  server_too_large: "its tool list alone is larger than a session carries",
  tools_unfinished: "reading its tool list ran out of time before the end",
  session_full: "the servers ahead of it filled what a session carries",
} as const;

/**
 * The line an attempt's first input starts with when the session's snapshot
 * left workspace MCP servers out: the engine sees no such tools and nothing
 * else tells it why. Servers are left out whole, never some of their tools.
 */
export function leftOutInputLine(
  config: Pick<RuntimeConfig, "workspace_mcp_left_out">,
): string | undefined {
  const left = config.workspace_mcp_left_out ?? [];
  if (left.length === 0) return undefined;
  const more = left.length - NAMES_SHOWN;
  return [
    `${left.length === 1 ? "1 workspace MCP server" : `${left.length} workspace MCP servers`} the agent has on did not fit in this session, so none of their tools can be called here. Servers ride whole in this order: the agent's own first, then the ones it called last, then the oldest.`,
    ...left
      .slice(0, NAMES_SHOWN)
      .map(
        (server) =>
          `- ${server.name} (${server.tools === 1 ? "1 tool" : `${server.tools} tools`}): ${WHY[server.reason]}`,
      ),
    ...(more > 0 ? [`- and ${more} more`] : []),
  ].join("\n");
}

/** What the attempt's first input starts with: `before`, then any restore gap. */
export function firstInputLine(
  before: string | undefined,
  unrestored: Parameters<typeof unrestoredInputLine>[0] | undefined,
  stash?: StashLeftOut,
  replaced?: ReplacedWorkspace,
): string | undefined {
  const lines = [
    before,
    replaced === undefined ? undefined : replacedBaseInputLine(replaced),
    unrestored === undefined ? undefined : unrestoredInputLine(unrestored),
    stash === undefined ? undefined : stashInputLine(stash),
  ].filter((line) => line !== undefined);
  return lines.length === 0 ? undefined : lines.join("\n\n");
}
