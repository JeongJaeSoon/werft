import type { RoutineRunOutcome, SlackStandingName } from "@werft-ai/contracts";

/**
 * What the database can say of the thing a standing notice is about. Each is
 * read off the stored state at the time of asking, never from an event, so a
 * restart, a late event or one told twice changes nothing.
 */
export type StandingFact =
  /** Its session is closed or hidden: nothing is left to go on. */
  | "session_over"
  /**
   * Its session began a turn after the one the notice is of; for one with no
   * session, its thread's work or conversation did.
   */
  | "later_turn"
  /** A turn goes on from its own, or waits to: a [Continue] would make none. */
  | "gone_on"
  /** Its session is not stopped, paused or held for a person any more. */
  | "session_goes_on"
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
  /** Its routine is on. */
  | "routine_on"
  /** Its routine is deleted or ended. */
  | "routine_over"
  /** Its look back is done, stopped or let go. */
  | "look_back_over"
  /** Its channel does not answer to mentions alone any more. */
  | "listen_changed"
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
  | "handed_work_over";

/** What became of the thing: work went on, or there is nothing left to do. */
export type StandingEnd = "went_on" | "over" | "muted";
export type Standing = "up" | StandingEnd;

/** How the thing a notice is about stands as its post is redrawn. */
export type SurfaceCardStanding = {
  standing: Standing;
  /** How a routine's run came out, on its first line. */
  run?: RoutineRunOutcome;
};

/** The facts that end a notice, the first that holds deciding how. */
type Rule = readonly (readonly [StandingFact, StandingEnd])[];

const WORK = [
  ["session_over", "over"],
  ["later_turn", "went_on"],
] as const satisfies Rule;
/** A cut-off turn's, with its [Continue]. */
const CUT = [...WORK, ["gone_on", "went_on"]] as const satisfies Rule;
const HELD = [
  ["session_over", "over"],
  ["session_goes_on", "went_on"],
] as const satisfies Rule;
const REQUEST = [["request_settled", "over"]] as const satisfies Rule;
const WAIT = [["wait_over", "over"]] as const satisfies Rule;
const MENTION = [
  ["mention_over", "over"],
  ["thread_muted", "muted"],
] as const satisfies Rule;
const SAVE = [
  ["session_over", "over"],
  ["saved", "went_on"],
] as const satisfies Rule;
const RUN = [["run_over", "over"]] as const satisfies Rule;
const ROUTINE = [
  ["routine_on", "went_on"],
  ["routine_over", "over"],
] as const satisfies Rule;
const ASK = [["ask_over", "over"]] as const satisfies Rule;
const CLEANUP = [["cleanup_over", "over"]] as const satisfies Rule;
const HANDED = [["handed_work_over", "over"]] as const satisfies Rule;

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
    ["session_over", "over"],
    ["thread_muted", "muted"],
    ["later_turn", "went_on"],
  ],
  cutTurnGaveUp: CUT,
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
  "repository.base_refused": WORK,
  "transcript.full": WORK,
  "save.dropped": WORK,
  "save.waits": WORK,
  "save.held_by_shutdown": WORK,

  taskClosingWait: [["session_over", "over"]],
  workStopped: HELD,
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
    ["session_over", "over"],
    ["request_settled", "went_on"],
  ],
  needsPersonRecovery: HELD,

  "save.limit": SAVE,
  "save.failing": SAVE,
  "ending.failing": SAVE,

  startLate: [["start_over", "over"]],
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

  "tool.reconnect_own": ASK,
  "tool.connect_own": ASK,
  "tool.reconnect": ASK,
  "tool.unconnected": ASK,
  "account.asked": ASK,
  "account.ask": ASK,
  "account.connect": ASK,
  "account.hold": REQUEST,
  "everyone.confirmationAwaited": ASK,
  hideAsk: ASK,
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
  "schedule.resume_asked": ROUTINE,
  "schedule.routine_stopped": ROUTINE,
  "schedule.stop_asked": [["look_back_over", "over"]],
  listenChanged: [["listen_changed", "over"]],

  "wait.armed": WAIT,
  "wait.held": [
    ["wait_over", "over"],
    ["wait_goes_on", "went_on"],
  ],
  "wait.refused": WORK,
  "wait.needs_person": WORK,

  cleanupNoticeTask: CLEANUP,
  cleanupNoticeSession: CLEANUP,

  codeChannelHeld: [["session_over", "over"]],
  codeChannelHeldInThread: [["session_over", "over"]],

  "handoff.under_way": HANDED,
  "handoff.done": HANDED,
  "handoff.not_done": HANDED,
  "handoff.stopped": HANDED,

  "repository.docker_on": [["docker_settled", "over"]],
} as const satisfies Record<SlackStandingName, Rule>;

/** The facts the rule of `name` reads, in the order they decide. */
export const standingRule = (name: SlackStandingName): Rule =>
  STANDING_RULES[name];

/** Whether the notice still holds, and what became of its thing if not. */
export function standingOf(
  name: SlackStandingName,
  holds: (fact: StandingFact) => boolean,
): Standing {
  for (const [fact, end] of standingRule(name)) if (holds(fact)) return end;
  return "up";
}
