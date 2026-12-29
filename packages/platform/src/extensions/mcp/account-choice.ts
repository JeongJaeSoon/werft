import type { AgentAccountOff, AgentId, UserId } from "@werft-ai/contracts";

/** Whether anyone in a channel is a guest or of another organization. */
export type McpChannelGuests = "absent" | "present" | "unknown";

/**
 * Where a session runs, as far as whose account its MCP calls may use.
 * - `channel`: a Slack channel, with its per-channel switch.
 * - `routine`: the channel a routine's turn runs in, with that switch. A
 *   routine is no person, so it never takes a person's account.
 * - `external`: a channel shared with another organization, or a turn a
 *   Slack guest or a person of another organization asked for.
 * - `team_web`: a web session only the agent's managing team sees, everyone
 *   whose words its turns act on being inside the agent.
 * - `wide_web`: a web session seen past that team (named people or teams,
 *   or the workspace of an agent that had no managing team), or one whose
 *   turns act on the words of anyone not known to be inside the agent.
 * - `personal`: a Slack DM, a web DM, or a web session only its owner sees.
 *   The agent's account only while `insideAgent`, the condition of
 *   `team_web`; the person's own is there to choose only when the turn is
 *   theirs to use it on.
 * `todo`: what whoever asked can do to have the agent's account used, where
 * that is known; it decides nothing.
 */
export type McpAccountPlace =
  | { kind: "channel"; switchedOn: boolean; guests: McpChannelGuests }
  | { kind: "routine"; switchedOn: boolean; guests: McpChannelGuests }
  | { kind: "external" }
  | { kind: "team_web" }
  | { kind: "wide_web"; todo?: AgentAccountOff["todo"] }
  | {
      kind: "personal";
      insideAgent: boolean;
      todo?: AgentAccountOff["todo"];
    };

/**
 * Whether a person's own account may go out in a session of this permission
 * mode: only where its engine's classifier judges each call, or the person is
 * asked. `plan`, `bypassPermissions` or a mode not known has neither.
 */
export const ownAccountMode = (mode: unknown): boolean =>
  mode === "auto" || mode === "default";

/** The connections the server has: the person's, the agent's, the workspace's. */
export type McpServerConnections = {
  user: UserId | null;
  agent: AgentId | null;
  workspace: boolean;
};

export type McpAccount =
  | { kind: "user"; userId: UserId }
  | { kind: "agent"; agentId: AgentId }
  | { kind: "workspace" };

export type McpAccountRefusal = "place_external" | "no_connection";

export type McpAccountChoice =
  | {
      outcome: "use";
      account: McpAccount;
      /**
       * A personal account was first in line and another was used: the
       * reply says so in one line.
       */
      announceSharedAccount: boolean;
    }
  | { outcome: "refused"; reason: McpAccountRefusal };

/**
 * Whose account one MCP call uses. A personal session, or the one request
 * a person chose to run on their own account, goes person, agent,
 * workspace; a personal session where someone not inside the agent asked
 * leaves out the agent's. A switched-on channel with no guest and a team-only web
 * session go agent, workspace. Anywhere else only the workspace's. The
 * tool's kind does not matter, and who asked only as far as `place` says.
 * A routine's turn is the exception: it goes as its channel does, and never
 * on a person's account.
 */
export function chooseMcpAccount(input: {
  place: McpAccountPlace;
  personalChosen: boolean;
  connections: McpServerConnections;
}): McpAccountChoice {
  const { place, personalChosen, connections } = input;
  let placeIsPersonal = false;
  let placeIsAgentFirst = false;
  switch (place.kind) {
    case "external":
      return { outcome: "refused", reason: "place_external" };
    case "personal":
      placeIsPersonal = true;
      placeIsAgentFirst = place.insideAgent === true;
      break;
    case "team_web":
      placeIsAgentFirst = true;
      break;
    case "channel":
    case "routine":
      placeIsAgentFirst =
        place.switchedOn === true && place.guests === "absent";
      break;
    case "wide_web":
      break;
    default: {
      const unknownPlace: never = place;
      throw new Error(`unknown MCP account place: ${String(unknownPlace)}`);
    }
  }
  const personal =
    place.kind !== "routine" && (personalChosen === true || placeIsPersonal);
  const agentFirst =
    placeIsAgentFirst || (personal && place.kind !== "personal");
  const account: McpAccount | null =
    personal && connections.user !== null
      ? { kind: "user", userId: connections.user }
      : agentFirst && connections.agent !== null
        ? { kind: "agent", agentId: connections.agent }
        : connections.workspace
          ? { kind: "workspace" }
          : null;
  if (account === null) return { outcome: "refused", reason: "no_connection" };
  return {
    outcome: "use",
    account,
    announceSharedAccount: personal && account.kind !== "user",
  };
}
