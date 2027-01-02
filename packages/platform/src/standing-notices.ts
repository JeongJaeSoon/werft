import {
  type RoutineRunOutcome,
  type SlackStandingName,
  type SlackStandingRule,
  slackNoticeUntil,
} from "@werft-ai/contracts";

/**
 * What the database can say of the thing a standing notice is about. Each is
 * read off the stored state at the time of asking, never from an event, so a
 * restart, a late event or one told twice changes nothing.
 */
export type StandingFact =
  /** Its session is closed or hidden: nothing is left to go on. */
  | "session_over"
  /** Its session is hidden, which an owner may take back. */
  | "session_hidden"
  /** Its session does not wrap up any more: all of it ended, or it is open. */
  | "wrapped_up"
  /**
   * Its session began a turn after the one the notice is of; for one with no
   * session, its thread's work or conversation did.
   */
  | "later_turn"
  /** A turn of its session after its own runs, or waits to. */
  | "later_turn_open"
  /** A turn of its session after its own ran to its end. */
  | "later_turn_done"
  /**
   * A turn goes on from its own, or waits to: a [Continue] would make none,
   * until that turn is cancelled before it begins.
   */
  | "gone_on"
  /** Its session is not stopped, paused or held for a person any more. */
  | "session_goes_on"
  /** An answer let its turn run on. */
  | "turn_answered"
  /** No request of its turn takes an answer. */
  | "request_settled"
  /** Its wait is over. */
  | "wait_over"
  /** Its wait is held no more. */
  | "wait_goes_on"
  /** Its mention is answered, given up or forgotten. */
  | "mention_over"
  /** Its thread is muted, which keeps lines on progress back. */
  | "thread_muted"
  /** Its request began, or will not. */
  | "start_over"
  /** Its session's work was saved since. */
  | "saved"
  /** Its routine's run is over. */
  | "run_over"
  /** A person asked for the work its routine's run left undone. */
  | "run_continued"
  /** Its routine is on. */
  | "routine_on"
  /** Its routine is deleted or ended. */
  | "routine_over"
  /** Its look back is done, stopped or let go. */
  | "look_back_over"
  /** Its look back is to come, and its work is paused. */
  | "look_back_paused"
  /** Its look back waits, stopped with its work, for a person's next words. */
  | "look_back_held"
  /** Its channel does not answer to mentions alone any more. */
  | "listen_changed"
  /** The account its work needs is there or may be used, and it goes on. */
  | "ask_taken"
  /** Its work waits for the account no more, though none came. */
  | "ask_lapsed"
  /** Its question about a person's account is answered or expired. */
  | "ask_over"
  /** Its channel's agent account is no longer paused for guests. */
  | "guest_pause_over"
  /** Its channel is not shared with another organization any more. */
  | "channel_unshared"
  /** Its agent's Docker choice was made. */
  | "docker_settled"
  /** Its session is not up for cleanup any more. */
  | "cleanup_over"
  /** The work its line links is not under way any more. */
  | "handed_work_over"
  /** Nothing its turn handed on waits to be passed back any more. */
  | "returns_told"
  /** Its address was asked for since, or is allowed or blocked by now. */
  | "address_settled"
  /** Who it is shown to was disabled or unlinked, or may not sign in now. */
  | "reader_out";

/**
 * What became of the thing: work went on, or there is nothing left to do.
 * `finished`: what went on is done. `broke_off`: it failed or was stopped.
 * `lapsed`: what it said would come of an answer does not any more. `held`: it
 * waits for a person's next words, its buttons as good as before; a request's
 * card waits for its paused session's resume, its buttons down until then.
 * `paused`: it waits for its work's resume, its buttons as good as before.
 */
export type StandingEnd =
  | "went_on"
  | "finished"
  | "broke_off"
  | "over"
  | "muted"
  | "lapsed"
  | "held"
  | "paused";
export type Standing = "up" | StandingEnd;
/**
 * The same as one word, `now:` before an end that may be taken back: its post
 * is drawn so, and drawn anew once it changes.
 */
export type StandingMark = Standing | `now:${StandingEnd}`;

/** How the thing a notice is about stands as its post is redrawn. */
export type SurfaceCardStanding = {
  standing: Standing;
  /** The end may be taken back, and the notice stand again. */
  forNow?: true;
  /** How a routine's run came out, on its first line. */
  run?: RoutineRunOutcome;
  /** When its routine was turned back on, in seconds; none where not known. */
  resumedAt?: number;
};

/**
 * The facts that end a notice, the first that holds deciding how; `for_now`
 * where the fact may cease to hold, and the notice come back.
 */
type Rule = readonly (
  | readonly [StandingFact, StandingEnd]
  | readonly [StandingFact, StandingEnd, "for_now"]
)[];

const HIDDEN = ["session_hidden", "over", "for_now"] as const;
const SESSION = [HIDDEN, ["session_over", "over"]] as const satisfies Rule;
const WORK = [...SESSION, ["later_turn", "went_on"]] as const satisfies Rule;

/**
 * What each `until` of a line's definition asks of the database. One table for
 * every surface and for both ends of a notice's life: a row is checked against
 * it before it is sent, and again for as long as it is up.
 */
export const STANDING_RULES: Readonly<Record<SlackStandingRule, Rule>> = {
  // How what went on came out, and until that is done, how it stands.
  cut_turn_goes_on: [
    HIDDEN,
    ["later_turn_done", "finished"],
    ["session_over", "over"],
    ["later_turn_open", "went_on", "for_now"],
    ["later_turn", "broke_off", "for_now"],
    ["gone_on", "broke_off", "for_now"],
  ],
  work_goes_on: WORK,
  session_goes_on: [...SESSION, ["session_goes_on", "went_on"]],
  session_over: SESSION,
  request_settled: [HIDDEN, ["request_settled", "over"]],
  turn_answered: [
    ...SESSION,
    ["turn_answered", "went_on"],
    ["request_settled", "over"],
  ],
  account_settled: [
    ["ask_taken", "went_on"],
    ["ask_lapsed", "lapsed"],
    ["ask_over", "over"],
  ],
  account_asked_over: [["ask_over", "over"]],
  // The turn that offers it ends right after, and later work may need the
  // address as well: no turn ends it, and it has no deadline.
  address_settled: [
    ...SESSION,
    ["address_settled", "over"],
    ["reader_out", "over"],
  ],
  mention_over: [
    ["mention_over", "over"],
    ["thread_muted", "muted"],
  ],
  start_over: [["start_over", "over"]],
  saved: [...SESSION, ["saved", "went_on"]],
  saved_or_over: [
    ["saved", "went_on"],
    ["start_over", "over"],
  ],
  wait_over: [["wait_over", "over"]],
  held_wait_goes_on: [
    ["wait_over", "over"],
    ["wait_goes_on", "went_on"],
  ],
  run_over: [["run_over", "over"]],
  // Given back where the session does not take what was asked.
  run_continued: [...WORK, ["run_continued", "went_on", "for_now"]],
  routine_on: [
    ["routine_on", "went_on"],
    ["routine_over", "over"],
  ],
  reminder_over: [
    ["look_back_over", "over"],
    ["look_back_paused", "paused", "for_now"],
    ["look_back_held", "held", "for_now"],
  ],
  listening_changed: [["listen_changed", "over"]],
  guest_pause_over: [["guest_pause_over", "over"]],
  channel_unshared: [["channel_unshared", "over"]],
  docker_settled: [["docker_settled", "over"]],
  cleanup_over: [["cleanup_over", "over"]],
  handed_work_over: [["handed_work_over", "over"]],
  returns_told: [["returns_told", "over"]],
  wrapped_up: [["wrapped_up", "over"]],
  retry_goes_on: [
    ...SESSION,
    ["thread_muted", "muted"],
    ["later_turn", "went_on"],
  ],
};

/** The facts the rule of `name` reads, in the order they decide. */
export const standingRule = (name: SlackStandingName): Rule => {
  const until = slackNoticeUntil(name);
  return until === null ? [] : STANDING_RULES[until];
};

/** Whether the notice still holds, and what became of its thing if not. */
export function noticeStandingOf(
  name: SlackStandingName,
  holds: (fact: StandingFact) => boolean,
): Standing {
  for (const [fact, end] of standingRule(name)) if (holds(fact)) return end;
  return "up";
}
