import type {
  AgentAccountOff,
  SlackUserKind,
  UserId,
} from "@werft-ai/contracts";
import type { AttemptRequesters } from "../attempt-requesters.ts";

/** Whose connection: a person's own, the agent's or the workspace's. */
export type McpConnectionOwner = "user" | "agent" | "workspace";

/** Whether anyone in a channel is a guest or of another organization. */
export type McpChannelGuests = "absent" | "present" | "unknown";

/**
 * A channel a session's answers land in, and the switch its agent's managers
 * have there: `paused` is on, and stopped since a guest was seen in it.
 */
export type McpPlaceChannel = {
  installationId: string | null;
  channelId: string | null;
  agentAccount: "on" | "off" | "paused";
};

/**
 * What the running turn was asked with by nobody known to be inside the agent:
 * a key, by who made it, or a comment on GitHub, by who wrote it. `unknown`:
 * whether it was cannot be told. Null for any other turn.
 */
export type McpAskedFromOutside = "key" | "comment" | "unknown" | null;

/**
 * What would have the agent's own account used, where that is known.
 * `outsiderReads`: someone outside the agent reads the answer, and is not to
 * hear from it that the agent has an account.
 * `outsidersKey`: a guest or another organization's person made the key, and
 * is named no service.
 */
type AgentAccountTodo = {
  todo?: AgentAccountOff["todo"];
  outsiderReads?: true;
  outsidersKey?: true;
};

/**
 * Who reads what a session's calls bring back: the channels it answers in
 * now, else who may open it.
 * - `personal`: a direct message, or a web session only its owner sees.
 * - `team_web`: a web session only the agent's managing team sees.
 * - `wide_web`: one seen past that team: named people or teams, a team that
 *   managed the agent before, or the workspace of an agent with none.
 * `insideAgent`: whoever started it, and everyone whose words its turns act
 * on, is inside the agent.
 */
export type McpPlace =
  | ({ kind: "personal" | "team_web"; insideAgent: boolean } & AgentAccountTodo)
  | ({ kind: "wide_web" } & AgentAccountTodo)
  | ({
      kind: "channels";
      channels: readonly McpPlaceChannel[];
    } & AgentAccountTodo);

/** What one call to a connected MCP server is judged on, read as it is made. */
export type McpConnectionFacts = {
  workspaceId: string;
  agentId: string;
  serverId: string;
  /** The server the session started with is still there, and on for the agent. */
  available: boolean;
  /** The server's address; null when it is gone. */
  url: string | null;
  /** The workspace's own connection; null when the server is gone. */
  connection: {
    state: "none" | "active" | "needs_reauth";
    generation: number;
  } | null;
  /** How the workspace's own connection signs in. */
  authKind: "none" | "oauth" | "bearer";
  /** The agent's own connection; null when it has none. */
  agentConnection: {
    state: "active" | "needs_reauth";
    generation: number;
    authKind: "oauth" | "bearer";
  } | null;
  /**
   * The own connection of the person who holds the session, signed in, once
   * every word the attempt's calls act on is theirs; null otherwise, whatever
   * they connected.
   */
  personConnection: {
    userId: UserId;
    generation: number;
    authKind: "oauth" | "bearer";
  } | null;
  /**
   * Why that person's own account is not there, where it would have come
   * first: they are to sign in to it again, or connected none, with the tools
   * (bare names) that write as the agent's own account is listed them.
   */
  ownAccountUnused?:
    | { reason: "sign_in_again" }
    | { reason: "not_connected"; writes: readonly string[] }
    | null;
  /** Null when neither has a connection of their own: nothing to choose. */
  place: McpPlace | null;
  /** The kind of requester the running turn goes back to; null when unknown. */
  askedBy: string | null;
  /** `unknown` too when neither has a connection of their own. */
  askedFromOutside: McpAskedFromOutside;
  /**
   * Who the running turn's Slack requester is to the workspace; `unknown`
   * for a turn that did not keep it, null when no turn runs or its requester
   * is no Slack person.
   */
  requesterSlackKind: SlackUserKind | "unknown" | null;
  /** Who asked for the turns the attempt has run, all together. */
  attemptRequesters: AttemptRequesters;
};

/** Reads the facts of a call; null when the session has no such server. */
export interface McpConnectionFactsReader<Facts extends McpConnectionFacts> {
  sessionState(input: {
    sessionId: string;
    attemptId: string;
    server: string;
  }): Promise<Facts | null>;
}

/** Asked about a channel whose agent account is on, before a call uses it. */
export interface ChannelAgentAccountGate {
  /** `unknown` is taken as `present`; may wait a few seconds. */
  guestsIn(
    workspaceId: string,
    agentId: string,
    channelId: string,
  ): Promise<McpChannelGuests>;
  /** Pauses the channel's agent account, once, and tells its managers. */
  pause(channel: {
    installationId: string;
    channelId: string;
  }): Promise<unknown>;
}
