import type { WaitId } from "@werft-ai/contracts";
import type {
  PullRequestWaitTarget,
  WaitReading,
  WaitSubject,
} from "../wait-github-read.ts";
import type { WaitTimeAsked } from "../wait-time.ts";

/** The session and attempt a tool call's grant names. */
export type WaitCall = { sessionId: string; attemptId: string };

/** A pull request whose reviews the server goes on with by itself. */
export type FollowedPullRequest = {
  repositoryId: string;
  pullRequestNumber: number;
};

/** What a session waits for, as `readToArm` found it. */
export type WaitArmRequest = {
  id: WaitId;
  target: Pick<PullRequestWaitTarget, "kind" | "repositoryId"> & WaitSubject;
  reading: Pick<
    Extract<WaitReading, { kind: "not_yet" }>,
    "againInMs" | "baseline" | "noneYet"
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

/**
 * `Monday 2027-01-04 09:00 (Asia/Seoul)`, so the day can be checked; in UTC
 * for no time zone.
 */
export type WaitTimeText = (at: Date, timeZone: string | null) => string;

export type WaitArmOutcome =
  | { outcome: "armed"; expiresAt: Date; asker: WaitAskerOfAgent }
  | { outcome: "refused"; reason: WaitArmRefusal };

export type WaitTimeRequest = { id: WaitId; at: WaitTimeAsked; note: string };

export type WaitTimeOutcome =
  | {
      outcome: "armed";
      dueAt: Date;
      /** The zone of the person it is for; null when it is not known. */
      timeZone: string | null;
      /** The time of one it took the place of that had woken no turn; or null. */
      replaced: Date | null;
    }
  | {
      outcome: "refused";
      reason:
        | WaitArmRefusal
        /** The thread's conversation set one for the same message. */
        | "set_in_thread"
        /** Turns waits woke set it, and a person has to ask for more. */
        | "chain_over"
        /** More than a year ahead. */
        | "too_far"
        /** A time on the person's clock, whose zone is not known. */
        | "no_time_zone";
    };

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
  /**
   * Sets the session's one time to look again, in place of the one it has.
   * `timeZoneOf` is asked with nothing locked.
   */
  armTime(
    call: WaitCall,
    request: WaitTimeRequest,
    timeZoneOf: WaitAskerTimeZone,
  ): Promise<WaitTimeOutcome>;
  /**
   * Ends the session's time to look again, and the one its thread's
   * conversation set for the same person; when it was for, null for none.
   */
  takeBackTime(call: WaitCall): Promise<Date | null>;
  /**
   * Goes on with each review of a pull request the running turn just opened,
   * with no one asking for it. Nothing, and no word of it, where `arm` would
   * refuse, or where the session had a wait for its reviews before: one that
   * was turned off stays so.
   */
  followReviews(
    call: WaitCall,
    pullRequest: FollowedPullRequest & { id: WaitId; againInMs: number },
  ): Promise<void>;
  /**
   * Turns going on by itself back on, for a pull request that is the
   * session's work, as the person whose turn runs asks for. It reads from
   * where it left off, so what came meanwhile is gone on with too. An open
   * wait for its reviews that another person asked for stays as it is.
   */
  followAgain(
    call: WaitCall,
    pullRequest: FollowedPullRequest & { id: WaitId },
  ): Promise<
    | WaitArmOutcome
    | {
        outcome: "refused";
        reason:
          | "not_asked_now"
          /** Another session's, no session's, or over. */
          | "not_its_work"
          /** On already, as another person's request. */
          | "on_for_another"
          /** Another person's ask waits for a review of it. */
          | "asked_by_another";
      }
  >;
  /**
   * Ends the session's own open waits of the kind on the commit or the pull
   * request, in the repository named (`owner/name` in lowercase) or in any
   * when none is. How many it ended.
   */
  takeBack(
    call: WaitCall,
    target: {
      kind: PullRequestWaitTarget["kind"];
      repositoryName: string | null;
    } & WaitSubject,
  ): Promise<number>;
}
