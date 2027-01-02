import type { AdmissionState } from "@werft-ai/contracts";

/** What a worker tells of the session it holds; refused from one that lost it. */
const WORKER_CALLS = [
  "worker_ready",
  "restore_mismatch",
  "input_taken",
  "turn_ended",
  "turn_unknown",
  "worker_released",
] as const;

export const ADMISSION_EVENTS = [
  // What a person or a caller asks of the session.
  "input",
  "pause",
  "resume",
  "terminate",
  "close",
  "stop",
  "restart",
  "interrupt",
  "start_fresh",
  "abandon",
  "confirm_completed",
  "recovery_close",
  "retry_restore",
  ...WORKER_CALLS,
  // What the platform sees of a worker from outside.
  "worker_claimed",
  "lease_expired",
  "worker_gone",
] as const;
export type AdmissionEvent = (typeof ADMISSION_EVENTS)[number];

/** What a cell may ask of the session besides its state. */
export type AdmissionFacts = {
  /** An execution is bound, whether or not its worker still holds the lease. */
  worker_bound: boolean;
  /** The bound worker still holds the session. */
  worker_held: boolean;
  turn_running: boolean;
  turn_queued: boolean;
  /** A person's interrupt of the running turn is not settled. */
  interrupt_asked: boolean;
  /** A turn's outcome is unknown and nobody decided on it. */
  unknown_turn: boolean;
  /** The checkpoint was taken at or after that turn. */
  unknown_covered: boolean;
  /** A checkpoint a worker may restore. */
  restore_point: boolean;
  /**
   * The same, and the session may go on from it: it is not stopped, its
   * restores do not keep failing and no restart is asked for.
   */
  saved_point: boolean;
  /** The turn cut off did something outside that nobody has confirmed. */
  outside_work: boolean;
  /** A turn ran that no such checkpoint holds, and no worker left unsaved. */
  uncovered: boolean;
  /** The same, and no start_fresh wrote it off. */
  gap: boolean;
  /** A person asked for a restart, which writes it off at the next claim. */
  restart_asked: boolean;
  /** A start_fresh over the unknown turn would give up more than that turn. */
  work_to_lose: boolean;
  /** Nothing of this context is saved, and its last turn gave no answer. */
  unanswered: boolean;
  /** Failed restores of its checkpoint, or a failed resume, are what stopped it. */
  restore_failed: boolean;
  /** The worker never got ready, and was the last one to be tried. */
  last_try: boolean;
  close_open: boolean;
  terminate_open: boolean;
};
type Condition = keyof AdmissionFacts | `not ${keyof AdmissionFacts}`;
type Told =
  | "unanswered"
  | "paused"
  | "pause_failed"
  | "pause_blocked"
  | "ended"
  | "interrupted";

/**
 * Where a session goes, the control receipts the event writes or settles as
 * "<operation> <status>", and what its thread is told; or why it is refused,
 * and nothing changes.
 */
export type AdmissionMove =
  | {
      to: AdmissionState;
      receipts?: readonly string[];
      told?: Told;
    }
  | { refused: string };

type Case = AdmissionMove & {
  when?: readonly Condition[];
};
/** The first case whose conditions all hold; null where the event cannot happen. */
export type AdmissionCell = readonly Case[] | null;

const go = (
  to: AdmissionState,
  receipts: readonly string[] = [],
  told?: Told,
): AdmissionMove => ({ to, receipts, ...(told && { told }) });
const refuse = (refused: string): AdmissionMove => ({ refused });
const always = (move: AdmissionMove): AdmissionCell => [move];

const RESUMABLE = ["restore_point", "not gap", "not unknown_turn"] as const;

/** `open`: the turns that can be left in this state. */
const interrupt = (
  state: AdmissionState,
  ...open: ("turn_running" | "turn_queued")[]
): AdmissionCell => [
  ...open.map((turn) => ({
    when: [turn],
    ...(turn === "turn_running"
      ? go(state, ["interrupt accepted"], "interrupted")
      : refuse("not_started")),
  })),
  go(state, ["interrupt succeeded"]),
];

/** Ends the session where it stands; `overtaken` is the control it cuts short. */
const terminate = (...overtaken: string[]): AdmissionCell => [
  {
    when: ["worker_bound"],
    ...go("closed", [...overtaken, "terminate accepted"], "ended"),
  },
  go("closed", [...overtaken, "terminate succeeded"], "ended"),
];

/** A state no recovery decision is for; `onTurn` refuses one on a turn. */
const noDecision = (onTurn: AdmissionCell) =>
  ({
    start_fresh: always(refuse("not_in_recovery")),
    abandon: onTurn,
    confirm_completed: onTurn,
    recovery_close: always(refuse("not_in_recovery")),
    retry_restore: always(refuse("not_restore_failed")),
  }) satisfies Partial<Record<AdmissionEvent, AdmissionCell>>;
const WORKER_BOUND = always(refuse("execution_unconfirmed"));
const NO_UNKNOWN_TURN = always(refuse("turn_not_unknown"));
const EITHER: AdmissionCell = [
  { when: ["worker_bound"], ...refuse("execution_unconfirmed") },
  refuse("turn_not_unknown"),
];

/** What a worker does that leaves the state as it is. */
const workerStays = (state: AdmissionState) =>
  ({
    worker_ready: always(go(state)),
    restore_mismatch: always(go(state)),
    turn_ended: always(go(state)),
    worker_released: always(go(state)),
    lease_expired: always(go(state)),
  }) satisfies Partial<Record<AdmissionEvent, AdmissionCell>>;

/** No worker holds the session in this state. */
const NO_WORKER = {
  worker_ready: null,
  restore_mismatch: null,
  input_taken: null,
  turn_ended: null,
  turn_unknown: null,
  worker_released: null,
} satisfies Partial<Record<AdmissionEvent, AdmissionCell>>;

/**
 * A draining worker is handed the turn it already runs again, and no other.
 */
const inputWhileDraining = (state: AdmissionState): AdmissionCell => [
  { when: ["turn_running"], ...go(state) },
  refuse("no_input"),
];

/**
 * Every state and event of a session's admission, as the code that moves it
 * behaves today; admission-machine.transitions.md holds the same table and
 * what it leaves out. packages/db/src/sessions/admission-machine.test.ts holds
 * table and code together; every write goes through `admissionBy`, below.
 */
export const ADMISSION_MOVES: Readonly<
  Record<AdmissionState, Readonly<Record<AdmissionEvent, AdmissionCell>>>
> = {
  active: {
    input: always(go("active", ["append_message accepted"])),
    pause: [
      {
        when: ["worker_held"],
        ...go("pausing", ["pause accepted"]),
      },
      { when: ["turn_running"], ...refuse("checkpoint_unavailable") },
      { when: ["not restore_point"], ...refuse("checkpoint_unavailable") },
      { when: ["uncovered"], ...refuse("checkpoint_unavailable") },
      { when: ["worker_bound"], ...go("pausing", ["pause accepted"]) },
      go("paused", ["pause succeeded"], "paused"),
    ],
    resume: always(refuse("rejected")),
    terminate: terminate(),
    close: [
      { when: ["worker_held"], ...go("closing", ["close accepted"]) },
      { when: ["turn_running"], ...refuse("checkpoint_unavailable") },
      { when: ["uncovered"], ...refuse("checkpoint_unavailable") },
      { when: ["worker_bound"], ...go("closed", ["close accepted"], "ended") },
      go("closed", ["close succeeded"], "ended"),
    ],
    stop: always(go("active")),
    restart: always(go("active")),
    interrupt: interrupt("active", "turn_running", "turn_queued"),
    ...noDecision(EITHER),
    ...workerStays("active"),
    input_taken: [
      { when: ["turn_running"], ...go("active") },
      { when: ["restart_asked"], ...refuse("no_input") },
      { when: ["turn_queued"], ...go("active") },
      refuse("no_input"),
    ],
    turn_unknown: always(go("recovery_required")),
    worker_claimed: always(go("active")),
    worker_gone: [
      // Waits at its last save to have it confirmed, or for a person.
      { when: ["saved_point", "outside_work"], ...go("recovery_required") },
      {
        when: ["interrupt_asked", "not saved_point"],
        ...go("recovery_required"),
      },
      {
        when: ["gap", "not restart_asked", "not saved_point"],
        ...go("recovery_required"),
      },
      {
        // Nothing to restore, so the thread's next message starts it over.
        when: ["last_try", "turn_queued", "not restore_point"],
        ...go("recovery_required", [], "unanswered"),
      },
      { when: ["last_try"], ...go("recovery_required") },
      go("active"),
    ],
  },
  pausing: {
    input: always(refuse("rejected")),
    pause: always(refuse("rejected")),
    resume: [
      {
        when: ["worker_held"],
        ...go("active", ["pause failed", "resume succeeded"]),
      },
      refuse("pause_committing"),
    ],
    terminate: always(
      go("closed", ["pause failed", "terminate accepted"], "ended"),
    ),
    close: always(refuse("rejected")),
    stop: always(go("pausing")),
    restart: always(go("pausing")),
    interrupt: interrupt("pausing", "turn_running", "turn_queued"),
    ...noDecision(WORKER_BOUND),
    ...workerStays("pausing"),
    input_taken: inputWhileDraining("pausing"),
    turn_unknown: always(go("recovery_required", ["pause failed"])),
    worker_claimed: null,
    worker_gone: [
      {
        when: ["saved_point", "interrupt_asked", "not outside_work"],
        ...go("active", ["pause failed"]),
      },
      {
        when: ["interrupt_asked"],
        ...go("recovery_required", ["pause failed"]),
      },
      {
        when: ["saved_point", "gap", "outside_work"],
        ...go("recovery_required", ["pause failed"], "pause_failed"),
      },
      {
        when: ["saved_point", "gap"],
        ...go("active", ["pause failed"], "pause_failed"),
      },
      {
        // The turn it cut has its own line.
        when: ["gap", "not restart_asked", "turn_running"],
        ...go("recovery_required", ["pause failed"]),
      },
      {
        when: ["gap", "not restart_asked"],
        ...go("recovery_required", ["pause failed"], "pause_blocked"),
      },
      {
        when: ["not restore_point"],
        ...go("active", ["pause failed"], "pause_failed"),
      },
      {
        when: ["uncovered"],
        ...go("active", ["pause failed"], "pause_failed"),
      },
      go("paused", ["pause succeeded"], "paused"),
    ],
  },
  paused: {
    input: always(refuse("rejected")),
    pause: always(refuse("rejected")),
    resume: always(go("resuming", ["resume accepted"])),
    terminate: always(go("closed", ["terminate succeeded"], "ended")),
    close: always(go("closed", ["close succeeded"], "ended")),
    stop: always(go("paused")),
    restart: always(go("paused")),
    interrupt: interrupt("paused", "turn_queued"),
    ...noDecision(NO_UNKNOWN_TURN),
    ...NO_WORKER,
    worker_claimed: null,
    lease_expired: null,
    worker_gone: null,
  },
  resuming: {
    input: always(refuse("rejected")),
    pause: always(refuse("rejected")),
    resume: always(refuse("rejected")),
    terminate: terminate("resume failed"),
    close: always(refuse("rejected")),
    stop: always(go("resuming")),
    restart: always(go("resuming")),
    interrupt: interrupt("resuming", "turn_queued"),
    ...noDecision(EITHER),
    ...workerStays("resuming"),
    worker_ready: always(go("active", ["resume succeeded"])),
    restore_mismatch: always(go("recovery_required", ["resume failed"])),
    input_taken: always(refuse("no_input")),
    turn_ended: null,
    turn_unknown: null,
    worker_claimed: always(go("resuming")),
    worker_gone: [
      { when: ["last_try"], ...go("recovery_required", ["resume failed"]) },
      go("resuming"),
    ],
  },
  stopping: {
    input: always(refuse("rejected")),
    pause: always(refuse("rejected")),
    resume: always(refuse("recovery_required")),
    terminate: [
      {
        when: ["terminate_open"],
        ...go("closed", ["terminate accepted", "terminate failed"], "ended"),
      },
      go("closed", ["terminate accepted"], "ended"),
    ],
    close: always(refuse("rejected")),
    stop: always(go("stopping")),
    restart: always(go("stopping")),
    interrupt: interrupt("stopping", "turn_running"),
    ...noDecision(WORKER_BOUND),
    recovery_close: [
      {
        when: ["terminate_open"],
        ...go(
          "closed",
          ["recovery_decision succeeded", "terminate failed"],
          "ended",
        ),
      },
      go("closed", ["recovery_decision succeeded"], "ended"),
    ],
    ...NO_WORKER,
    worker_claimed: null,
    lease_expired: always(go("stopping")),
    worker_gone: [
      { when: ["terminate_open"], ...go("closed", ["terminate succeeded"]) },
      {
        when: ["turn_running"],
        ...go("recovery_required", ["revoke_execution succeeded"]),
      },
      go("stopped", ["revoke_execution succeeded"]),
    ],
  },
  stopped: {
    input: always(refuse("rejected")),
    pause: always(refuse("rejected")),
    resume: [
      { when: RESUMABLE, ...go("active", ["resume succeeded"]) },
      refuse("checkpoint_unavailable"),
    ],
    terminate: always(go("closed", ["terminate succeeded"], "ended")),
    close: [
      { when: RESUMABLE, ...go("closed", ["close succeeded"], "ended") },
      refuse("recovery_required"),
    ],
    stop: always(go("stopped")),
    restart: [
      { when: RESUMABLE, ...go("stopped") },
      refuse("recovery_required"),
    ],
    interrupt: interrupt("stopped", "turn_queued"),
    ...noDecision(NO_UNKNOWN_TURN),
    start_fresh: [
      { when: RESUMABLE, ...refuse("not_in_recovery") },
      go("active", ["recovery_decision succeeded"]),
    ],
    recovery_close: [
      { when: RESUMABLE, ...refuse("not_in_recovery") },
      go("closed", ["recovery_decision succeeded"], "ended"),
    ],
    ...NO_WORKER,
    worker_claimed: null,
    lease_expired: null,
    worker_gone: null,
  },
  recovery_required: {
    input: [
      { when: ["worker_bound"], ...refuse("rejected") },
      // Goes on from the last save, with what waited in line before it.
      {
        when: ["saved_point", "unknown_turn"],
        ...go("active", ["append_message accepted"]),
      },
      {
        when: ["saved_point", "gap"],
        ...go("active", ["append_message accepted"]),
      },
      {
        when: ["saved_point", "outside_work"],
        ...go("active", ["append_message accepted"]),
      },
      { when: ["unknown_turn", "work_to_lose"], ...refuse("rejected") },
      { when: ["unanswered"], ...go("active", ["append_message accepted"]) },
      refuse("rejected"),
    ],
    pause: always(refuse("rejected")),
    resume: always(refuse("recovery_required")),
    terminate: terminate(),
    close: always(refuse("recovery_required")),
    stop: always(go("recovery_required")),
    restart: [
      { when: ["worker_bound"], ...refuse("recovery_required") },
      { when: ["saved_point", "unknown_turn"], ...go("active") },
      { when: ["saved_point", "gap"], ...go("active") },
      { when: ["saved_point", "outside_work"], ...go("active") },
      refuse("recovery_required"),
    ],
    interrupt: interrupt("recovery_required", "turn_queued"),
    start_fresh: [
      { when: ["worker_bound"], ...refuse("execution_unconfirmed") },
      {
        when: ["unknown_turn", "work_to_lose"],
        ...refuse("unknown_turn_left"),
      },
      go("active", ["recovery_decision succeeded"]),
    ],
    abandon: [
      { when: ["worker_bound"], ...refuse("execution_unconfirmed") },
      { when: ["not unknown_turn"], ...refuse("turn_not_unknown") },
      go("stopped", ["recovery_decision succeeded"]),
    ],
    confirm_completed: [
      { when: ["worker_bound"], ...refuse("execution_unconfirmed") },
      { when: ["not unknown_turn"], ...refuse("turn_not_unknown") },
      { when: ["not unknown_covered"], ...refuse("checkpoint_not_covering") },
      go("stopped", ["recovery_decision succeeded"]),
    ],
    recovery_close: always(
      go("closed", ["recovery_decision succeeded"], "ended"),
    ),
    retry_restore: [
      { when: ["not restore_failed"], ...refuse("not_restore_failed") },
      { when: ["worker_bound"], ...refuse("execution_unconfirmed") },
      go("active", ["recovery_decision succeeded"]),
    ],
    ...workerStays("recovery_required"),
    input_taken: always(refuse("no_input")),
    turn_ended: null,
    turn_unknown: null,
    worker_claimed: null,
    worker_gone: [
      { when: ["saved_point", "outside_work"], ...go("recovery_required") },
      { when: ["saved_point", "unknown_turn"], ...go("active") },
      go("recovery_required"),
    ],
  },
  closing: {
    input: always(refuse("rejected")),
    pause: always(refuse("rejected")),
    resume: always(refuse("rejected")),
    terminate: always(
      go("closed", ["close failed", "terminate accepted"], "ended"),
    ),
    close: always(refuse("rejected")),
    stop: always(refuse("closed")),
    restart: always(refuse("closed")),
    interrupt: interrupt("closing", "turn_running", "turn_queued"),
    ...noDecision(WORKER_BOUND),
    ...workerStays("closing"),
    input_taken: inputWhileDraining("closing"),
    turn_unknown: always(go("closing")),
    worker_claimed: null,
    worker_gone: always(go("closed", ["close succeeded"], "ended")),
  },
  closed: {
    input: always(refuse("rejected")),
    pause: always(refuse("rejected")),
    resume: always(refuse("rejected")),
    terminate: [
      { when: ["close_open"], ...refuse("replayed") },
      { when: ["terminate_open"], ...refuse("replayed") },
      refuse("rejected"),
    ],
    close: always(refuse("rejected")),
    stop: always(refuse("closed")),
    restart: always(refuse("closed")),
    interrupt: [
      { when: ["turn_running", "terminate_open"], ...refuse("replayed") },
      ...(interrupt("closed", "turn_running") ?? []),
    ],
    start_fresh: always(refuse("rejected")),
    abandon: always(refuse("rejected")),
    confirm_completed: always(refuse("rejected")),
    recovery_close: always(refuse("rejected")),
    retry_restore: always(refuse("rejected")),
    ...NO_WORKER,
    worker_claimed: null,
    lease_expired: always(go("closed")),
    worker_gone: [
      { when: ["close_open"], ...go("closed", ["close succeeded"]) },
      { when: ["terminate_open"], ...go("closed", ["terminate succeeded"]) },
      go("closed"),
    ],
  },
};

/**
 * The states each cause moves a session into. The first are events of the
 * table, those that move one at all; the rest are the platform's own ways,
 * which the table leaves out (admission-machine.transitions.md says what each
 * is).
 */
export const ADMISSION_TARGETS = {
  input: ["active"],
  pause: ["pausing", "paused"],
  resume: ["active", "resuming"],
  terminate: ["closed"],
  close: ["closing", "closed"],
  restart: ["active"],
  start_fresh: ["active"],
  abandon: ["stopped"],
  confirm_completed: ["stopped"],
  recovery_close: ["closed"],
  retry_restore: ["active"],
  worker_ready: ["active"],
  restore_mismatch: ["recovery_required"],
  turn_unknown: ["recovery_required"],
  worker_gone: ["active", "paused", "stopped", "recovery_required", "closed"],

  park: ["pausing", "active", "resuming"],
  token_pause: ["pausing", "resuming"],
  platform_stop: ["pausing", "paused", "active"],
  execution_revoked: ["stopping", "stopped"],
  source_deleted: ["pausing", "paused", "stopping", "stopped"],
  checkpoint_lost: ["recovery_required"],
  transcript_blocked: ["recovery_required"],
  work_confirmed: ["active"],
  gap_at_claim: ["recovery_required", "active"],
  launch_refused: ["recovery_required"],
  task_ended: ["closing", "closed"],
  purged: ["closed"],
} as const satisfies Record<string, readonly AdmissionState[]>;

/** A cause that may move a session into every state of `To`. */
type AdmissionCause<To extends AdmissionState> = {
  [Cause in keyof typeof ADMISSION_TARGETS]: [To] extends [
    (typeof ADMISSION_TARGETS)[Cause][number],
  ]
    ? Cause
    : never;
}[keyof typeof ADMISSION_TARGETS];
export type AdmissionCauses<To extends AdmissionState> = readonly [
  AdmissionCause<To>,
  ...AdmissionCause<To>[],
];

/**
 * What a write that moves a session sets, the one way to write its admission:
 * `by` is every cause the write is made for, each of which ADMISSION_TARGETS
 * lets into `to`.
 */
export const admissionBy = <const To extends AdmissionState>(
  to: To,
  ..._by: AdmissionCauses<To>
): { admissionState: To } => ({ admissionState: to });

const holds = (facts: AdmissionFacts, condition: Condition) =>
  condition.startsWith("not ")
    ? !facts[condition.slice(4) as keyof AdmissionFacts]
    : facts[condition as keyof AdmissionFacts];

/** The table's answer: its own case, so a test can tell which ones it reached. */
export function admissionMove(
  state: AdmissionState,
  event: AdmissionEvent,
  facts: AdmissionFacts,
): AdmissionMove | null {
  if (
    (WORKER_CALLS as readonly string[]).includes(event) &&
    !facts.worker_held
  ) {
    return refuse("stale_worker");
  }
  return (
    ADMISSION_MOVES[state][event]?.find(({ when = [] }) =>
      when.every((condition) => holds(facts, condition)),
    ) ?? null
  );
}
