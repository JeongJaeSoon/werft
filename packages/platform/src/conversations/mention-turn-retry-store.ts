import {
  CONVERSATION_TURN_OUTPUT_BLOCKED,
  type ConversationInputId,
  type ConversationTurnId,
} from "@werft-ai/contracts";
import type { ConversationTurnOutcome } from "../ports/conversation-turn-queue.ts";
import type { RequesterRefusal } from "./web-inputs.ts";

/**
 * How many times a mention's turn is tried for the model's own end, the first
 * included: one that ends with no decision and nothing out of it is tried
 * again with the same input under the next attempt number, up to this. A try
 * that ended outside the model is no such try (`MENTION_TURN_OUTSIDE_RETRY`).
 */
export const MENTION_TURN_ATTEMPTS = 3;
/**
 * How long after a try ended the next one is queued, by the attempt that
 * ended: the second at once, the third this long after the second.
 */
export const MENTION_TURN_RETRY_DELAYS_MS = [0, 10_000] as const;
/** The ends of a try that are outside the model: tried again by time. */
export const MENTION_TURN_OUTSIDE_REASONS = [
  "engine_failed",
  "not_taken",
  "lease_expired",
] as const;
/**
 * A try that ended outside the model is tried again after each gap in turn
 * (the last one over and over), by the tries of its input that so ended, and
 * given up once the next would be queued `giveUpAfterMs` past the input's
 * first counted try. What tries refused a place held is left out of that time.
 * The first of them goes at once after a lease that ran out with no model call
 * made: the turn was lost on its way to a runtime, and nothing need recover.
 */
export const MENTION_TURN_OUTSIDE_RETRY = {
  retryGaps: [10_000, 30_000, 60_000, 120_000, 300_000],
  giveUpAfterMs: 30 * 60_000,
} as const;
/**
 * How long after a try ended its call still out is waited for: a topic takes
 * one call at a time, so a try again would be refused beside it. Past this
 * a try whose engine failed has its calls closed and is tried again; any
 * other ends on the failure line.
 */
export const MENTION_TURN_CALL_SETTLE_WAIT_MS = 30_000;
/**
 * A try refused for want of a place (its topic's one call held by another)
 * is no try of the input: it is written again after this, uncounted, and
 * waits in the queue until the place is free. It never ends on the failure
 * line: nothing failed. So is a try that ended waiting on its provider,
 * whose next try stands where it stood in the provider's line.
 */
export const MENTION_TURN_PLACE_RETRY_MS = 5_000;
/**
 * How long after a mention came in its try waits in its queue before its
 * thread is told, once for the mention, that it will be answered after what
 * came first. The try waits on however long that is while a runtime is there
 * (`PERSON_TURN_TAKE_MS` with none).
 */
export const MENTION_TURN_WAIT_LINE_MS = 10_000;
/**
 * How long after a mention came in its try, still in its queue, has its
 * thread told, once for the mention, that its answer runs late, while a
 * runtime is there (`PERSON_TURN_RUNTIME_SEEN_MS`). From then the console's
 * installation readers see it waiting, and once a runtime takes it its thread
 * is told it is picked up.
 */
export const MENTION_TURN_LATE_LINE_MS = 120_000;
/**
 * How long the try of a mention, a DM or a web input waits in its queue with
 * no runtime there to take it. While one is, it waits for its place however
 * long that is. A mention's try that waits it out tells its caller it cannot
 * be answered, and ends with no try after it: a runtime back later answers
 * none of it.
 */
export const PERSON_TURN_TAKE_MS = 2 * 60_000;
/**
 * The same wait for a try that would end with nothing said (a reply in a
 * thread the agent is in, a mention with no one to show the line to): nothing
 * is given up early that no one hears of.
 */
export const UNTOLD_TURN_TAKE_MS = 30 * 60_000;
/**
 * How long after the wait of a `PERSON_TURN_TAKE_MS` try last started again
 * the queue starts it again, while a runtime is there: the take time runs from
 * about when one was last seen. A longer wait starts again at its half.
 */
export const PERSON_TURN_WAIT_RENEW_MS = 30_000;
/**
 * A waiting try whose take time started again this lately has a runtime there.
 * Longer than the renewal and a runtime's longest quiet between two asks.
 */
export const PERSON_TURN_RUNTIME_SEEN_MS = 60_000;

/** Where a mention turn stands as a try of its input. */
export type MentionTurnAttempt = {
  inputId: ConversationInputId;
  attempt: number;
  /**
   * The tries of its input that count, this one included: one refused for
   * want of a place does not, nor one that ended waiting on its provider, nor
   * one that ended outside the model.
   */
  counted: number;
  /** The tries of its input that ended outside the model, this one included. */
  outsideTries: number;
  /**
   * When the input's first try that was not refused a place, nor ended
   * waiting on its provider, was queued; null when there is none yet.
   */
  firstTriedAt: Date | null;
  /** How long the input's tries refused a place since then held it. */
  placeHeldMs: number;
  /**
   * Whether it ended waiting on its provider: its call told to wait its turn
   * in the provider's line, or answered 429 with a wait in seconds, and no
   * call of it gone since. Waited out as a refused place is.
   */
  waitedOnProvider: boolean;
  /**
   * Whether a call of it was larger than all its provider gives its
   * connection and model: no wait and no try again lets it through.
   */
  callTooLarge: boolean;
  /**
   * Whether the provider refused a call of it for the connection's key or
   * its model, and still does: the next try's call would be refused too.
   */
  providerRefused: boolean;
  /** When its queue ended it; null while the queue has not. */
  endedAt: Date | null;
  /**
   * Whether anything of it left the turn: a decision or a task's effect
   * recorded, or a Slack row written for it (its 👀, answer or a thread
   * line). Provider calls do not count: each try reserves its own.
   */
  wentOut: boolean;
  /** Whether it made a model call at all, or its runtime never got that far. */
  called: boolean;
  /** Whether a call of it is still out, its report not in. */
  callInFlight: boolean;
  /**
   * Whether its queue ended it untaken once it had waited a person's take
   * time out (`PERSON_TURN_TAKE_MS`): no runtime was there all that while.
   */
  waitedOut: boolean;
  /** Whether its agent is paused or archived now. */
  agentInactive: boolean;
};

/**
 * A thread line of a mention's try: `waiting` once per input, as a try still
 * waits for its cell, unless `retrying` came first; `late` once per input,
 * as a try still waits past the late line's time, unless `retrying` came
 * first; `retrying` once per input, as it is tried again. These three are one
 * post: the next takes over the words of the one that is up. Then the last
 * lines, each its own post: `failed` once its last try ended with no decision; `budget`, the account's
 * refusal, `too_large`, a call larger than all its provider gives,
 * `provider_refused`, a call its provider refused for the connection's key or
 * its model, `output_blocked`, an answer its provider's content filter stopped,
 * and `expired`, no runtime there for its whole wait, each with no try again;
 * `unfinished` once a try its writer never queued ended, or a turn no longer
 * tried again for another of those who asked in it, the person asked to send
 * it again; `author_unconfirmed`, who wrote it not told in time, to them
 * alone; `agent_inactive`, its agent paused.
 */
export type MentionTurnLine =
  | "waiting"
  | "late"
  | "retrying"
  | MentionTurnLastLine
  | "unfinished"
  | "author_unconfirmed"
  | "agent_inactive";

/** Those its tries end on. */
export type MentionTurnLastLine =
  | "failed"
  | "budget"
  | "too_large"
  | "provider_refused"
  | "output_blocked"
  | "expired";

export const outputBlocked = (outcome: ConversationTurnOutcome): boolean =>
  "detail" in outcome && outcome.detail === CONVERSATION_TURN_OUTPUT_BLOCKED;

export interface MentionTurnRetryStore {
  /** Null for a turn its queue never held. */
  attemptOf(turnId: ConversationTurnId): Promise<MentionTurnAttempt | null>;
  /**
   * Enqueues the line in the turn's topic thread: `no_thread` when there is
   * no thread, or Slack app, to say it in; `silent` when the try is not
   * one to speak for: an emergency stop ended it, or (for its last line)
   * its mention is a next try's now, or it holds none (but a reply's budget).
   * `slackUserId`: said of that person, one of those who asked in it: to them
   * alone where the line is one person's, else once for them all.
   */
  tell(
    turnId: ConversationTurnId,
    line: MentionTurnLine,
    slackUserId?: string,
  ): Promise<"enqueued" | "duplicate" | "no_thread" | "silent">;
  /**
   * Up to `limit` mention or DM tries still waiting in their queue `waitMs`
   * after the mention came in (its first try was written), by the database's
   * clock, which the console's count of late mentions reads too, oldest
   * first: none whose input has its `waiting` or `retrying` line written, nor
   * one of a thread whose other mention, told it waits, is still queued or out.
   */
  waitedPast(waitMs: number, limit: number): Promise<ConversationTurnId[]>;
  /**
   * As `waitedPast`, for the `late` line: none whose input has its `late` or
   * `retrying` line written, nor one of a thread whose other mention, told
   * it runs late, is still queued or out.
   */
  latePast(waitMs: number, limit: number): Promise<ConversationTurnId[]>;
  /**
   * Closes the ended try's calls still out, so its topic's next call can go.
   * What each reserved stays held until its report, which is cost alone.
   */
  closeCalls(turnId: ConversationTurnId): Promise<void>;
  /** Lets go of the input the try kept for one after it. */
  letGo(turnId: ConversationTurnId): Promise<void>;
  /**
   * Keeps the input of a try whose message is given up unanswered for its
   * days from `at`, for no try after it.
   */
  keepUnanswered(turnId: ConversationTurnId, at: Date): Promise<void>;
  /** Lets go of up to `limit` unanswered inputs past their days; how many. */
  forgetUnanswered(at: Date, limit: number): Promise<number>;
  /** Writes on the try's row that its input's tries were given up with it. */
  gaveUp(turnId: ConversationTurnId): Promise<void>;
  /**
   * Writes on the try's row that its provider refused the connection's key or
   * model: the refusal itself is gone once that is put right.
   */
  providerRefused(turnId: ConversationTurnId): Promise<void>;
  /** Writes on the try's row that none followed it, and why of who asked. */
  requesterRefused(
    turnId: ConversationTurnId,
    refusal: RequesterRefusal,
  ): Promise<void>;
}
