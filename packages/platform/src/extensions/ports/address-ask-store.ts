/** The card that offers to ask the workspace's owners for a refused address. */
export type AddressAskCard = {
  workspaceId: string;
  agentId: string;
  sessionId: string;
  attemptId: string;
  /** The person it is shown to, who alone can press it in Slack. */
  userId: string;
  /** They may ask only for what a turn of their own was refused. */
  ownTurnsOnly: boolean;
  host: string;
  /** Absent: the one it was last refused at. */
  port: number | undefined;
  why: string;
};

/**
 * `offered` shows a card now; `shown_before`: the one in the thread waits
 * still. `asked`: the agent has a request for the address open. `returned`: an
 * owner turned one down since the session was refused the address.
 * `not_refused`: the session has no record of a refusal of it. `not_opened`:
 * allowing the address ends no refusal of it. `not_theirs`: the person may not
 * ask for it, as no turn of theirs was refused it.
 */
export type AddressAskOutcome =
  | {
      outcome: "offered" | "shown_before" | "asked";
      host: string;
      port: number;
      why: string;
    }
  | {
      outcome:
        | "not_refused"
        | "not_opened"
        | "not_theirs"
        | "allowed"
        | "blocked"
        | "returned"
        | "turn_over";
    };

export type AddressAskStore = {
  /**
   * Shows the card: to the person alone in the thread their request came
   * from, and as the call's own result on the web. It asks for nothing; the
   * press does, judged by who pressed.
   */
  offer(card: AddressAskCard): Promise<AddressAskOutcome>;
};
