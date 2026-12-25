import type { WaitId } from "@werft-ai/contracts";
import type { SessionPush } from "../../action/ports/push-intents.ts";
import type {
  PullRequestWaitTarget,
  WaitReading,
} from "../wait-github-read.ts";

/** The session and attempt a tool call's grant names. */
export type WaitCall = { sessionId: string; attemptId: string };

/** What a session waits for, as `readToArm` found it. */
export type WaitArmRequest = {
  id: WaitId;
  /** By its number, or by the session's push that is to open it. */
  target: Pick<PullRequestWaitTarget, "kind" | "repositoryId"> &
    ({ pullRequestNumber: number } | { pushIntentId: string });
  reading: Pick<
    Extract<WaitReading, { kind: "not_yet" }>,
    "againInMs" | "baseline" | "headBranch"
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
  /** A person started the session over: the turn is of the context given up. */
  | "restarted"
  /** The end date is not after now. */
  | "past_end"
  /** Someone not known to be a member took part (`attemptRequesterRefusal`). */
  | "outsider";

/** The person a wait is for, as the agent's Slack app may know them. */
export type WaitAskerOfAgent = {
  workspaceId: string;
  agentId: string;
  askedBy: { kind: "user" | "slack_user"; id: string };
};

/** The time zone a wait's person reads Slack in; null when it is not known. */
export type WaitAskerTimeZone = (
  asker: WaitAskerOfAgent,
) => Promise<string | null>;

/** A wait's end as its line on the screen dates it for its person. */
export type WaitEndText = (
  asker: WaitAskerOfAgent,
  expiresAt: Date,
) => Promise<string>;

export type WaitArmOutcome =
  | { outcome: "armed"; expiresAt: Date; asker: WaitAskerOfAgent }
  | { outcome: "refused"; reason: WaitArmRefusal };

/**
 * Waits as the session that arms them has them. The session, its agent and
 * workspace and who asked come from the call's grant and the turn it is
 * running; nothing in a tool's arguments names them.
 */
export interface WaitArmStore {
  /**
   * Why the call's turn may not have GitHub read for a wait, judged before
   * anything is read, or null. `arm` judges the same again.
   */
  readRefused(
    call: WaitCall,
  ): Promise<Extract<WaitArmRefusal, "no_turn" | "outsider"> | null>;
  arm(call: WaitCall, request: WaitArmRequest): Promise<WaitArmOutcome>;
  /** The session's own push of that id, or null, as for one there is not. */
  pushOf(call: WaitCall, pushIntentId: string): Promise<SessionPush | null>;
  /**
   * Ends the session's own open waits of the kind on the pull request, in the
   * repository named (`owner/name` in lowercase) or in any when none is; or
   * on the one a push of the session is to open. How many it ended.
   */
  takeBack(
    call: WaitCall,
    target: { kind: PullRequestWaitTarget["kind"] } & (
      | { pullRequestNumber: number; repositoryName: string | null }
      | { pushIntentId: string }
    ),
  ): Promise<number>;
}
