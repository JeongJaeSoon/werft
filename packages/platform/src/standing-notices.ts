import type { RoutineRunOutcome, SlackStandingName } from "@werft-ai/contracts";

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
 */
export type StandingEnd =
  | "went_on"
  | "finished"
  | "broke_off"
  | "over"
  | "muted"
  | "lapsed"
  | "held";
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
 * A cut-off turn's, which a [Continue] or a person's words take on. It says
 * how what went on came out, and until that is done, how it stands.
 */
const CUT = [
  HIDDEN,
  ["later_turn_done", "finished"],
  ["session_over", "over"],
  ["later_turn_open", "went_on", "for_now"],
  ["later_turn", "broke_off", "for_now"],
  ["gone_on", "broke_off", "for_now"],
] as const satisfies Rule;
const HELD = [
  ...SESSION,
  ["session_goes_on", "went_on"],
] as const satisfies Rule;
const REQUEST = [HIDDEN, ["request_settled", "over"]] as const satisfies Rule;
const WAIT = [["wait_over", "over"]] as const satisfies Rule;
const MENTION = [
  ["mention_over", "over"],
  ["thread_muted", "muted"],
] as const satisfies Rule;
const SAVE = [...SESSION, ["saved", "went_on"]] as const satisfies Rule;
const START = [["start_over", "over"]] as const satisfies Rule;
const RUN = [["run_over", "over"]] as const satisfies Rule;
const ROUTINE = [
  ["routine_on", "went_on"],
  ["routine_over", "over"],
] as const satisfies Rule;
const ASK = [["ask_over", "over"]] as const satisfies Rule;
const ACCOUNT = [
  ["ask_taken", "went_on"],
  ["ask_lapsed", "lapsed"],
  ["ask_over", "over"],
] as const satisfies Rule;
const CLEANUP = [["cleanup_over", "over"]] as const satisfies Rule;
const HANDED = [["handed_work_over", "over"]] as const satisfies Rule;
/**
 * The turn that offers it ends right after, and later work may need the
 * address as well: no turn ends it, and it has no deadline.
 */
const ADDRESS = [
  ...SESSION,
  ["address_settled", "over"],
  ["reader_out", "over"],
] as const satisfies Rule;

/**
 * When each notice that stands comes down. One table for every surface and
 * for both ends of a notice's life: a row is checked against it before it is
 * sent, and again for as long as it is up. A standing notice with no rule
 * here does not compile.
 */
export const STANDING_RULES = {
  workerGone: CUT,
  ownershipLost: CUT,
  storageUnavailable: CUT,
  cutTurnRetrying: [
    ...SESSION,
    ["thread_muted", "muted"],
    ["later_turn", "went_on"],
  ],
  cutTurnGaveUp: CUT,
  answeredUnsaved: CUT,
  cutRoutineOfGuest: WORK,
  cutRoutineUnconfirmed: WORK,
  startFresh: WORK,
  toolCallLimit: WORK,
  turnStalled: WORK,
  noCapacityPaused: HELD,
  sessionLimitSpend: WORK,
  replyUndelivered: WORK,
  botTalkWaitsForPerson: WORK,
  "model.removed": WORK,
  "session.runtime_retired": WORK,
  "session.worker_outdated": WORK,
  "repository.base_refused": WORK,
  "transcript.full": WORK,
  "save.dropped": WORK,
  "save.waits": CUT,
  "save.held_by_shutdown": WORK,

  taskClosingWait: [["wrapped_up", "over"]],
  workStopped: HELD,
  workPausing: HELD,
  workPaused: HELD,
  workPausedAwaitingInput: HELD,
  workPausedInputHeld: HELD,
  workPausedEmergencyStop: HELD,
  workPausedHeavyTokenUse: HELD,
  workPausedOverBudget: HELD,
  outsidePaused: HELD,
  outsidePausedBy: HELD,
  outsidePauseFailed: WORK,
  outsidePauseBlocked: HELD,
  needsPersonInput: [
    ...SESSION,
    ["turn_answered", "went_on"],
    ["request_settled", "over"],
  ],
  needsPersonRecovery: HELD,

  "save.limit": SAVE,
  "save.failing": SAVE,
  "save.turn_waits": [
    ["saved", "went_on"],
    ["start_over", "over"],
  ],
  "save.under_way": START,
  "ending.failing": SAVE,

  startLate: START,
  mentionWaiting: MENTION,
  mentionLate: MENTION,
  mentionRetrying: MENTION,

  "request.permission": REQUEST,
  "request.push": REQUEST,
  "request.on_web": REQUEST,
  approvalWaitParked: REQUEST,
  approvalWaitReminder: REQUEST,
  approvalWaitLastDay: REQUEST,
  approvalCallDm: REQUEST,
  approvalWaitExpired: WORK,
  approvalWaitEnded: WORK,
  approvalWaitCut: WORK,

  "tool.reconnect_own": ACCOUNT,
  "tool.connect_own": ACCOUNT,
  "tool.reconnect": ACCOUNT,
  "tool.unconnected": ACCOUNT,
  "account.asked": ASK,
  "account.ask": ACCOUNT,
  "account.connect": ACCOUNT,
  "account.hold": REQUEST,
  "everyone.confirmationAwaited": ASK,
  "emoji.pick": ASK,

  agentAccountGuestPaused: [["guest_pause_over", "over"]],
  agentAccountGuestsLeftAdmin: [["guest_pause_over", "over"]],
  channelSharedAdmin: [["channel_unshared", "over"]],

  routineLabel: RUN,
  routineRunEnded: RUN,
  routineRunStopped: RUN,
  routineRunFailed: RUN,
  routineRunSkipped: RUN,
  routinePausedMissed: ROUTINE,
  routinePausedIgnored: ROUTINE,
  routinePausedRunTokenMax: ROUTINE,
  routinePausedThreadGone: ROUTINE,
  routinePausedMakerUnseen: ROUTINE,
  routineRunInterrupted: WORK,
  routineRunTokenMax: WORK,
  // Given back where the session does not take what was asked.
  "routine.not_done": [...WORK, ["run_continued", "went_on", "for_now"]],
  "schedule.resume_asked": ROUTINE,
  "schedule.routine_stopped": ROUTINE,
  "schedule.stop_asked": [
    ["look_back_over", "over"],
    ["look_back_held", "held", "for_now"],
  ],
  listenChanged: [["listen_changed", "over"]],

  "wait.armed": WAIT,
  "wait.held": [
    ["wait_over", "over"],
    ["wait_goes_on", "went_on"],
  ],
  "wait.refused": WORK,
  "wait.needs_person": WORK,
  "wait.fixes_stopped": WORK,

  cleanupNoticeOwn: CLEANUP,
  cleanupNoticeSession: CLEANUP,

  codeChannelHeld: SESSION,
  codeChannelHeldInThread: SESSION,

  "handoff.under_way": HANDED,
  "handoff.done": HANDED,
  "handoff.not_done": HANDED,
  "handoff.stopped": HANDED,

  "repository.docker_on": [["docker_settled", "over"]],
  addressAsk: ADDRESS,
} as const satisfies Record<SlackStandingName, Rule>;

/** The facts the rule of `name` reads, in the order they decide. */
export const standingRule = (name: SlackStandingName): Rule =>
  STANDING_RULES[name];

/** Whether the notice still holds, and what became of its thing if not. */
export function noticeStandingOf(
  name: SlackStandingName,
  holds: (fact: StandingFact) => boolean,
): Standing {
  for (const [fact, end] of standingRule(name)) if (holds(fact)) return end;
  return "up";
}
