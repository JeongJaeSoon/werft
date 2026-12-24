import type { AdmissionState } from "@werft-ai/contracts";

/** What a person or a caller asks of a session. */
export const ADMISSION_REQUESTS = [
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
] as const;

/** What a worker tells of the session it holds; refused from one that lost it. */
export const ADMISSION_WORKER_CALLS = [
  "worker_ready",
  "restore_mismatch",
  "input_taken",
  "turn_ended",
  "turn_unknown",
  "worker_released",
] as const;

/** What the platform sees of a worker from outside. */
export const ADMISSION_WORKER_SIGHTINGS = [
  "worker_claimed",
  "lease_expired",
  "worker_gone",
] as const;

export const ADMISSION_EVENTS = [
  ...ADMISSION_REQUESTS,
  ...ADMISSION_WORKER_CALLS,
  ...ADMISSION_WORKER_SIGHTINGS,
] as const;
export type AdmissionEvent = (typeof ADMISSION_EVENTS)[number];

/** What a cell may ask of the session besides its state. */
export const ADMISSION_CONDITIONS = [
  /** An execution is bound, whether or not its worker still holds the lease. */
  "worker_bound",
  /** The bound worker still holds the session. */
  "worker_held",
  "turn_running",
  "turn_queued",
  /** A person's interrupt of the running turn is not settled. */
  "interrupt_asked",
  /** A turn's outcome is unknown and nobody decided on it. */
  "unknown_turn",
  /** The checkpoint was taken at or after that turn. */
  "unknown_covered",
  /** A checkpoint a worker may restore. */
  "restore_point",
  /** A turn ran that no such checkpoint holds. */
  "uncovered",
  /** The same, and no start_fresh wrote it off. */
  "gap",
  /** A person asked for a restart, which writes it off at the next claim. */
  "restart_asked",
  /** A start_fresh over the unknown turn would give up more than that turn. */
  "work_to_lose",
  /** Failed restores of its checkpoint are what stopped it. */
  "restore_failed",
  /** The worker never got ready, and was the last one to be tried. */
  "last_try",
  "close_open",
  "terminate_open",
] as const;
export type AdmissionCondition = (typeof ADMISSION_CONDITIONS)[number];
export type AdmissionFacts = Readonly<Record<AdmissionCondition, boolean>>;

/**
 * Where a session goes, the control receipts the event writes or settles as
 * "<operation> <status>", and what its thread is told; or why it is refused,
 * and nothing changes.
 */
export type AdmissionMove =
  | {
      to: AdmissionState;
      receipts?: readonly string[];
      told?: "paused" | "ended" | "interrupted";
    }
  | { refused: string };

type Case = AdmissionMove & {
  when?: readonly (AdmissionCondition | `not ${AdmissionCondition}`)[];
};
/** The first case whose conditions all hold; null where the event cannot happen. */
export type AdmissionCell = readonly Case[] | null;

const go = (
  to: AdmissionState,
  receipts: readonly string[] = [],
  told?: "paused" | "ended" | "interrupted",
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
 * what it leaves out. Nothing reads it to move a session yet: the test in
 * packages/db/src/sessions/admission-machine.test.ts holds the two together.
 */
export const ADMISSION_MOVES: Readonly<
  Record<AdmissionState, Readonly<Record<AdmissionEvent, AdmissionCell>>>
> = {
  active: {
    input: always(go("active", ["append_message accepted"])),
    pause: [
      {
        when: ["worker_held"],
        ...go("pausing", ["pause accepted"], "paused"),
      },
      { when: ["turn_running"], ...refuse("checkpoint_unavailable") },
      { when: ["not restore_point"], ...refuse("checkpoint_unavailable") },
      { when: ["uncovered"], ...refuse("checkpoint_unavailable") },
      {
        when: ["worker_bound"],
        ...go("pausing", ["pause accepted"], "paused"),
      },
      go("paused", ["pause succeeded"], "paused"),
    ],
    resume: always(refuse("rejected")),
    terminate: [
      {
        when: ["worker_bound"],
        ...go("stopping", ["terminate accepted"], "ended"),
      },
      go("stopped", ["terminate succeeded"], "ended"),
    ],
    close: [
      { when: ["worker_held"], ...go("closing", ["close accepted"], "ended") },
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
      { when: ["interrupt_asked"], ...go("recovery_required") },
      { when: ["gap", "not restart_asked"], ...go("recovery_required") },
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
      go("stopping", ["pause failed", "terminate accepted"], "ended"),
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
        when: ["interrupt_asked"],
        ...go("recovery_required", ["pause failed"]),
      },
      {
        when: ["gap", "not restart_asked"],
        ...go("recovery_required", ["pause failed"]),
      },
      { when: ["not restore_point"], ...go("active", ["pause failed"]) },
      { when: ["uncovered"], ...go("active", ["pause failed"]) },
      go("paused", ["pause succeeded"]),
    ],
  },
  paused: {
    input: always(refuse("rejected")),
    pause: always(refuse("rejected")),
    resume: always(go("resuming", ["resume accepted"])),
    terminate: always(go("stopped", ["terminate succeeded"], "ended")),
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
    terminate: [
      {
        when: ["worker_bound"],
        ...go("stopping", ["resume failed", "terminate accepted"], "ended"),
      },
      go("stopped", ["resume failed", "terminate succeeded"], "ended"),
    ],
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
    terminate: always(go("stopping", ["terminate accepted"])),
    close: always(refuse("rejected")),
    stop: always(go("stopping")),
    restart: always(go("stopping")),
    interrupt: interrupt("stopping", "turn_running"),
    ...noDecision(WORKER_BOUND),
    recovery_close: always(
      go(
        "closed",
        ["recovery_decision succeeded", "terminate failed"],
        "ended",
      ),
    ),
    ...NO_WORKER,
    worker_claimed: null,
    lease_expired: always(go("stopping")),
    worker_gone: [
      {
        when: ["turn_running"],
        ...go("recovery_required", ["terminate succeeded"]),
      },
      go("stopped", ["terminate succeeded"]),
    ],
  },
  stopped: {
    input: always(refuse("rejected")),
    pause: always(refuse("rejected")),
    resume: [
      { when: RESUMABLE, ...go("active", ["resume succeeded"]) },
      refuse("checkpoint_unavailable"),
    ],
    terminate: always(go("stopped", ["terminate succeeded"])),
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
    input: always(refuse("rejected")),
    pause: always(refuse("rejected")),
    resume: always(refuse("recovery_required")),
    terminate: [
      {
        when: ["worker_bound"],
        ...go("closed", ["terminate accepted"], "ended"),
      },
      go("closed", ["terminate succeeded"], "ended"),
    ],
    close: always(refuse("recovery_required")),
    stop: always(go("recovery_required")),
    restart: always(refuse("recovery_required")),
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
      go("active", ["recovery_decision succeeded"]),
    ],
    ...workerStays("recovery_required"),
    input_taken: always(refuse("no_input")),
    turn_ended: null,
    turn_unknown: null,
    worker_claimed: null,
    worker_gone: always(go("recovery_required")),
  },
  closing: {
    input: always(refuse("rejected")),
    pause: always(refuse("rejected")),
    resume: always(refuse("rejected")),
    terminate: always(go("stopping", ["close failed", "terminate accepted"])),
    close: always(refuse("rejected")),
    stop: always(refuse("closed")),
    restart: always(refuse("closed")),
    interrupt: interrupt("closing", "turn_running", "turn_queued"),
    ...noDecision(WORKER_BOUND),
    ...workerStays("closing"),
    input_taken: inputWhileDraining("closing"),
    turn_unknown: always(go("recovery_required", ["close failed"])),
    worker_claimed: null,
    worker_gone: [
      { when: ["turn_running"], ...go("recovery_required", ["close failed"]) },
      {
        when: ["gap", "not restart_asked"],
        ...go("recovery_required", ["close failed"]),
      },
      { when: ["uncovered"], ...go("active", ["close failed"]) },
      go("closed", ["close succeeded"]),
    ],
  },
  closed: {
    input: always(refuse("rejected")),
    pause: always(refuse("rejected")),
    resume: always(refuse("rejected")),
    terminate: always(refuse("rejected")),
    close: always(refuse("rejected")),
    stop: always(refuse("closed")),
    restart: always(refuse("closed")),
    interrupt: interrupt("closed", "turn_running"),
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

const holds = (
  facts: AdmissionFacts,
  condition: AdmissionCondition | `not ${AdmissionCondition}`,
) =>
  condition.startsWith("not ")
    ? !facts[condition.slice(4) as AdmissionCondition]
    : facts[condition as AdmissionCondition];

/** The table's answer: its own case, so a test can tell which ones it reached. */
export function admissionMove(
  state: AdmissionState,
  event: AdmissionEvent,
  facts: AdmissionFacts,
): AdmissionMove | null {
  if (
    (ADMISSION_WORKER_CALLS as readonly string[]).includes(event) &&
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
