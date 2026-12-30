import type { McpRefusal, OwnAccountUnused } from "@werft-ai/contracts";

/** What a turn went without, said under its answer; none when absent or null. */
export type SurfaceTurnNotes = {
  /**
   * Why the turn did not use the workspace's MCP servers: `shared_channel`,
   * its place is shared with another organization; `requester`, a Slack guest
   * or a person of another organization asked for it; `unconfirmed`, Slack
   * could not tell either; `earlier_requester`, such a person asked for
   * another turn of the same work; `agent_turn`, the same, where the agent
   * carried on by itself.
   */
  workspaceToolsSkipped?:
    | "shared_channel"
    | "requester"
    | "unconfirmed"
    | "earlier_requester"
    | "agent_turn"
    | null;
  /**
   * A GitHub tool was refused in the turn because a guest, or someone who
   * could not be confirmed, took part in its work.
   */
  githubRefused?: true | null;
  /** The MCP servers the turn called on another account than the person's own. */
  ownAccountsUnused?: readonly OwnAccountUnused[] | null;
  /**
   * The MCP servers that did not take a call of the turn, each once per
   * reason. One the asker's own account might do is asked about instead.
   */
  mcpRefusals?: readonly McpRefusal[] | null;
  /**
   * The addresses off the lists that the egress refused in the turn, in any
   * of its attempts, each once, by first refusal.
   */
  egressDenied?: readonly { host: string; port: number }[] | null;
  /** Those of them the asker was shown a card about, since the turn was sent. */
  egressOffered?: readonly { host: string; port: number }[] | null;
  /**
   * The person told of them may open the session on the web, where they are
   * asked for. Absent, no page is linked.
   */
  egressPageOpens?: true | null;
  /**
   * The thread is one no address is ever named in: someone outside the company
   * asked, or its channel is shared or of unknown kind. Absent, who reads the
   * channel is asked as the row is sent.
   */
  egressWithheld?: true | null;
};
