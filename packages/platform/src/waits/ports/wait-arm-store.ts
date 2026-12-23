import type { WaitId } from "@werft-ai/contracts";
import type { WaitGitHubReader, WaitReading } from "../wait-github-read.ts";

/** The session and attempt a tool call's grant names. */
export type WaitCall = { sessionId: string; attemptId: string };

/** What a session waits for, as `readToArm` found it. */
export type WaitArmRequest = {
  id: WaitId;
  target: Omit<Parameters<WaitGitHubReader["read"]>[0], "sessionId">;
  reading: Pick<
    Extract<WaitReading, { kind: "not_yet" }>,
    "againInMs" | "baseline"
  >;
  note: string;
  /** The end date asked for; null for the one a wait gets by itself. */
  until: Date | null;
};

export type WaitArmRefusal =
  /** The call's attempt runs no turn: it ended, or another took it over. */
  | "no_turn"
  /** The turn is a key's or a bot's, so there is no person to answer to. */
  | "no_person"
  /** The agent has no budget of its own, or one of zero. */
  | "no_budget"
  /** A person turned off the wait that woke this turn. */
  | "turned_off"
  /** The end date is not after now. */
  | "past_end";

export type WaitArmOutcome =
  | { outcome: "armed"; expiresAt: Date }
  | { outcome: "refused"; reason: WaitArmRefusal };

/**
 * Waits as the session that arms them has them. The session, its agent and
 * workspace and who asked come from the call's grant and the turn it is
 * running; nothing in a tool's arguments names them.
 */
export interface WaitArmStore {
  arm(call: WaitCall, request: WaitArmRequest): Promise<WaitArmOutcome>;
  /**
   * Ends the session's own open waits of the kind on the pull request, in the
   * repository named, or in any when none is. How many it ended.
   */
  takeBack(
    call: WaitCall,
    target: {
      kind: WaitArmRequest["target"]["kind"];
      pullRequestNumber: number;
      /** `owner/name` in lowercase. */
      repositoryName: string | null;
    },
  ): Promise<number>;
}
