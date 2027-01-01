import type { RuntimeConfig, StashLeftOut } from "@werft-ai/contracts";
import type { ReplacedWorkspace } from "./replaced-workspace.ts";
import {
  CONTENTS_ON_DEMAND_INPUT_LINE,
  emptySubmodulesInputLine,
  lostSubmodulesInputLine,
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
function leftOutInputLine(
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

/**
 * The line for servers with no account to call them on until the person signs
 * in to theirs again. They are told under the answer once; an answer to what
 * they ask of such a server has to come from the agent.
 */
function signInAgainInputLine(
  config: Pick<RuntimeConfig, "workspace_mcp_sign_in_again">,
): string | undefined {
  const servers = config.workspace_mcp_sign_in_again ?? [];
  if (servers.length === 0) return undefined;
  const more = servers.length - NAMES_SHOWN;
  const named = [
    ...servers.slice(0, NAMES_SHOWN),
    ...(more > 0 ? [`${more} more`] : []),
  ].join(", ");
  return `The person you are working for connected an account of their own to these MCP servers and has to sign in to it again: ${named}. No other account is there to use, so none of their tools can be called here. If the person asks for something that needs one of them, say they have to sign in again, under My account in the web console. The tools are back from the first message after they do.`;
}

const AGENT_ACCOUNT_TODO = {
  new_session:
    "say it cannot be used in this session, and that they can start a new session themselves and ask for it there",
  new_key:
    "say it cannot be used with the API key this was asked with, and that someone on the agent's team or an agent manager has to make a new key and start a new session with it",
} as const;

/** The lines for servers that only the agent's own account would do for. */
function agentAccountOffInputLine(
  config: Pick<RuntimeConfig, "workspace_mcp_agent_account_off">,
): string | undefined {
  const off = config.workspace_mcp_agent_account_off ?? [];
  const lines = (["new_session", "new_key"] as const).flatMap((todo) => {
    const servers = off.filter((server) => server.todo === todo);
    if (servers.length === 0) return [];
    const more = servers.length - NAMES_SHOWN;
    const named = [
      ...servers.slice(0, NAMES_SHOWN).map(({ name }) => name),
      ...(more > 0 ? [`${more} more`] : []),
    ].join(", ");
    return `Your own account at these MCP servers is not used in this session, so none of their tools can be called here: ${named}. If someone asks for something that needs one of them, ${AGENT_ACCOUNT_TODO[todo]}. Give no other reason.`;
  });
  return lines.length === 0 ? undefined : lines.join("\n\n");
}

/** Which workspace MCP servers the session lacks, and why. */
export const absentServersInputLine = (config: RuntimeConfig) =>
  [
    leftOutInputLine(config),
    signInAgainInputLine(config),
    agentAccountOffInputLine(config),
  ]
    .filter((line) => line !== undefined)
    .join("\n\n") || undefined;

/** What the attempt's first input starts with: `before`, then what the workspace lacks. */
export function firstInputLine(
  before: string | undefined,
  stash?: StashLeftOut,
  contentsOnDemand = false,
): string | undefined {
  const lines = [
    before,
    stash === undefined ? undefined : stashInputLine(stash),
    contentsOnDemand ? CONTENTS_ON_DEMAND_INPUT_LINE : undefined,
  ].filter((line) => line !== undefined);
  return lines.length === 0 ? undefined : lines.join("\n\n");
}

/**
 * What a restore left behind, by name. The names are the repository's, so
 * these go as the first input's `notices` and never in its message.
 */
export const restoreNotices = (left: {
  replaced?: ReplacedWorkspace | undefined;
  unrestored?: Parameters<typeof unrestoredInputLine>[0] | undefined;
  submodules?: Parameters<typeof emptySubmodulesInputLine>[0] | undefined;
  lost?: Parameters<typeof lostSubmodulesInputLine>[0] | undefined;
}): string[] => [
  ...(left.replaced ? [replacedBaseInputLine(left.replaced)] : []),
  ...(left.unrestored ? [unrestoredInputLine(left.unrestored)] : []),
  ...(left.submodules ? [emptySubmodulesInputLine(left.submodules)] : []),
  ...(left.lost ? [lostSubmodulesInputLine(left.lost)] : []),
];
