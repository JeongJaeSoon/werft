/** The card that offers to ask the workspace's admins for a refused address. */
export type AddressAskCard = {
  workspaceId: string;
  agentId: string;
  sessionId: string;
  attemptId: string;
  /** The person it is shown to, who alone can press it in Slack. */
  userId: string;
  host: string;
  /** Absent: the one it was last refused at. */
  port: number | undefined;
  why: string;
};

/**
 * `offered`: shown, or shown before. `asked`: the agent has a request for the
 * address open. `not_refused`: the session has no record of a refusal of it.
 */
export type AddressAskOutcome =
  | { outcome: "offered" | "asked"; host: string; port: number; why: string }
  | { outcome: "not_refused" | "allowed" | "blocked" | "turn_over" };

export type AddressAskStore = {
  /**
   * Shows the card: to the person alone in the thread their request came
   * from, and as the call's own result on the web. It asks for nothing; the
   * press does, judged by who pressed.
   */
  offer(card: AddressAskCard): Promise<AddressAskOutcome>;
};
