import type { ConversationRollout } from "@werft-ai/contracts";

type Place = { workspaceId: string; agentId: string };

export type ConversationRolloutChange =
  | {
      /** `unchanged`: the switch already held the value; nothing is written. */
      outcome: "changed" | "unchanged";
      before: ConversationRollout;
      after: ConversationRollout;
      /** Buffered messages a change to `off` removed. */
      bufferedDropped: number;
      /** Slack turns not started yet that a change from `on` cancelled. */
      cancelledTurns: number;
      /** Open links given the report mode they had, as the default moved. */
      reportModesKept: number;
      /** Threads of cancelled turns whose line could not be queued. */
      untoldThreads: number;
    }
  /** `on_requires_shadow`: `on` asked of a switch at `off`. */
  | { outcome: "not_found" | "not_admin" | "on_requires_shadow" };

/** An agent's conversation switch, as a workspace admin reads and changes it. */
export interface ConversationRolloutStore {
  /**
   * Whether the user is a live admin of the workspace now, read
   * without a lock: for what a screen offers, not for a write.
   */
  manages(workspaceId: string, userId: string): Promise<boolean>;
  /** The live agent's switch, or null for none. */
  rolloutOf(place: Place): Promise<ConversationRollout | null>;
  /**
   * Changes the switch by the admin `by.userId`, checked under its lock:
   * `on` is taken from `shadow` alone, and a change from `on` cancels the
   * agent's turns not started yet.
   */
  set(
    input: Place & {
      rollout: ConversationRollout;
      by: { userId: string };
      requestId?: string;
    },
  ): Promise<ConversationRolloutChange>;
}
